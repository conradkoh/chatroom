// fallow-ignore-file complexity unused-class-member
/**
 * Stdio JSON-RPC 2.0 client for the DeepSeek Harness (`dsh --profile sdk`) runtime.
 *
 * Wire shapes are copied from `@deepseek-ai/dsh-sdk-protocol@0.3.0-rc.4`. Do not add
 * the protocol or SDK packages as CLI dependencies. The transport is
 * newline-delimited JSON-RPC over the child's stdin and stdout, with bounded line
 * framing. Server requests answer `approval/request` with `{ outcome: 'rejected' }`
 * and every other method with `-32601`. Shutdown follows the protocol request, stdin
 * EOF, SIGTERM, then SIGKILL.
 */

import type { Readable, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

// ─── Wire shapes (copied from @deepseek-ai/dsh-sdk-protocol@0.3.0-rc.4) ──────

export interface InitializeParams {
  cwd: string;
  approvalRequests?: boolean;
  provider: string;
  model: string;
  reasoningEffort?: string;
  maxTokens?: number;
  capabilities?: { userQuestions?: boolean };
}

export interface InitializeResult {
  serverInfo: { name: string; version: string };
}

export type DeepseekPromptContentBlock =
  | { type: 'text'; text: string }
  | {
      type: 'image';
      data: string;
      mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
      name?: string;
    };

export interface SessionPromptParams {
  sessionId: string;
  contentBlocks: DeepseekPromptContentBlock[];
  timeZone?: string;
}

export interface SessionPromptResult {
  messageId: string;
}

export interface SessionQueryParams {
  sessionId: string;
  contentBlocks: DeepseekPromptContentBlock[];
  timeZone?: string;
}

export type SessionQueryResult =
  ({ kind: 'prompt' } & SessionPromptResult) | { kind: 'command'; execution: unknown };

export interface SessionResumeParams {
  sessionId: string;
  permissionMode?: string;
}

export interface SessionWaitParams {
  sessionId: string;
}

export interface SessionWorkingDirectoryParams {
  sessionId: string;
}

export interface SessionWorkingDirectorySetParams extends SessionWorkingDirectoryParams {
  path: string;
}

export interface SessionWorkingDirectoryResult {
  cwd: string;
}

// fallow-ignore-next-line unused-type
export interface SessionEventNotification {
  sessionId: string;
  event: {
    type: string;
    data: Record<string, unknown>;
    seq?: number;
    time?: number;
    [key: string]: unknown;
  };
}

// fallow-ignore-next-line unused-type
export interface SessionStatusNotification {
  sessionId: string;
  status: 'idle' | 'running';
}

// fallow-ignore-next-line unused-type
export interface SessionQueryCompletedNotification {
  sessionId: string;
  commandId: string;
  finalResponse: string;
  finishReason: string;
}

// fallow-ignore-next-line unused-type
export interface SubagentStartedNotification {
  parentSessionId: string;
  childSessionId: string;
}

// fallow-ignore-next-line unused-type
export interface SubagentFinishedNotification {
  provider: string;
  agentId: string;
  parentSessionId: string;
  childSessionId: string;
  status: 'ok' | 'error';
  stopReason: unknown;
  lastAssistantMessage?: unknown[];
}

// fallow-ignore-next-line unused-type
export interface ApprovalRequestParams {
  sessionId: string;
  toolName: string;
  callId?: string;
  reason?: string;
}

export interface ApprovalRequestResult {
  outcome: 'allowed-once' | 'rejected' | 'cancelled';
}

// ─── Errors ───────────────────────────────────────────────────────────────────

// fallow-ignore-next-line unused-export
export class DeepseekRpcError extends Error {
  readonly code: number | undefined;
  readonly data: unknown;

  constructor(code: number | undefined, message: string, data?: unknown) {
    super(message);
    this.name = 'DeepseekRpcError';
    this.code = code;
    this.data = data;
  }
}

// fallow-ignore-next-line unused-export
export class DeepseekRpcTimeoutError extends Error {
  readonly method: string;
  readonly timeoutMs: number;

  constructor(method: string, timeoutMs: number) {
    super(`DeepSeek RPC request "${method}" timed out after ${timeoutMs} ms`);
    this.name = 'DeepseekRpcTimeoutError';
    this.method = method;
    this.timeoutMs = timeoutMs;
  }
}

// fallow-ignore-next-line unused-export
export class DeepseekTransportClosedError extends Error {
  constructor(message = 'DeepSeek transport is closed') {
    super(message);
    this.name = 'DeepseekTransportClosedError';
  }
}

// ─── Child port ───────────────────────────────────────────────────────────────

export interface DeepseekChildLike {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly pid?: number | undefined;
  kill(signal?: NodeJS.Signals): boolean;
  on(
    event: 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void
  ): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export type DeepseekNotificationHandler = (method: string, params: Record<string, unknown>) => void;

export type DeepseekRequestHandler = (
  method: string,
  params: Record<string, unknown>
) => Promise<unknown>;

export interface DeepseekRpcClientOptions {
  requestTimeoutMs?: number;
  onStderr?: (line: string) => void;
  redact?: string[];
  shutdownTimeoutMs?: number;
  disposeEofGraceMs?: number;
  disposeGraceMs?: number;
  maxLineBytes?: number;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const SESSION_PROMPT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 2_000;
const DEFAULT_DISPOSE_EOF_GRACE_MS = 2_000;
const DEFAULT_DISPOSE_GRACE_MS = 2_000;
const DEFAULT_MAX_LINE_BYTES = 16 * 1024 * 1024;
const STDERR_LINE_CAP = 64 * 1024;
const JSONRPC_VERSION = '2.0';

interface ResolvedOptions {
  requestTimeoutMs: number;
  onStderr?: ((line: string) => void) | undefined;
  redact: string[];
  shutdownTimeoutMs: number;
  disposeEofGraceMs: number;
  disposeGraceMs: number;
  maxLineBytes: number;
}

interface PendingRequest {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toBuffer(chunk: Buffer | string): Buffer {
  return Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
}

export class DeepseekRpcClient {
  private readonly child: DeepseekChildLike;
  private readonly options: ResolvedOptions;
  private started = false;
  private closing = false;
  private closePromise?: Promise<void> | undefined;
  private failure?: Error | undefined;
  private exited = false;
  private readonly exitWaiters: (() => void)[] = [];
  private readonly exitHandlers = new Set<
    (code: number | null, signal: NodeJS.Signals | null) => void
  >();
  private nextId = 1;
  private stdoutBuffer = '';
  private stderrBuffer = '';
  private readonly pending = new Map<number, PendingRequest>();
  private readonly notificationHandlers = new Set<DeepseekNotificationHandler>();
  private readonly transportClosedHandlers = new Set<(error: Error) => void>();
  private requestHandler?: DeepseekRequestHandler | undefined;

  constructor(child: DeepseekChildLike, options: DeepseekRpcClientOptions = {}) {
    this.child = child;
    this.options = {
      requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      onStderr: options.onStderr,
      redact: [...(options.redact ?? [])].filter((secret) => secret.length > 0),
      shutdownTimeoutMs: options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
      disposeEofGraceMs: options.disposeEofGraceMs ?? DEFAULT_DISPOSE_EOF_GRACE_MS,
      disposeGraceMs: options.disposeGraceMs ?? DEFAULT_DISPOSE_GRACE_MS,
      maxLineBytes: options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES,
    };
  }

  /** Attach stream and process listeners. Idempotent. */
  start(): void {
    if (this.started) return;
    this.started = true;
    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');

    this.child.stdout.on('data', (chunk: Buffer | string) => {
      this.onStdoutData(stdoutDecoder.write(toBuffer(chunk)));
    });
    this.child.stdout.on('end', () => {
      this.onStdoutData(stdoutDecoder.end());
      this.failTransport(new DeepseekTransportClosedError('DeepSeek process stdout closed'));
    });
    this.child.stdout.on('error', (error: Error) => {
      this.failTransport(
        new DeepseekTransportClosedError(`DeepSeek stdout error: ${error.message}`)
      );
    });
    this.child.stdin.on('error', (error: Error) => {
      this.failTransport(
        new DeepseekTransportClosedError(`DeepSeek stdin error: ${error.message}`)
      );
    });

    this.child.stderr.on('data', (chunk: Buffer | string) => {
      this.onStderrData(stderrDecoder.write(toBuffer(chunk)));
    });
    this.child.stderr.on('end', () => {
      const remainder = this.stderrBuffer + stderrDecoder.end();
      this.stderrBuffer = '';
      for (const line of remainder.split(/\r?\n/)) this.forwardStderr(line);
    });
    this.child.stderr.on('error', () => undefined);

    this.child.on('exit', (code, signal) => this.handleExit(code, signal));
    this.child.on('error', (error: Error) => {
      this.failTransport(
        new DeepseekTransportClosedError(`DeepSeek process error: ${error.message}`)
      );
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  /** Subscribe to child exit. Returns an unsubscribe function. */
  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): () => void {
    this.exitHandlers.add(listener);
    return () => {
      this.exitHandlers.delete(listener);
    };
  }

  /** Register a notification handler. Returns an unsubscribe function. */
  onNotification(handler: DeepseekNotificationHandler): () => void {
    this.notificationHandlers.add(handler);
    return () => {
      this.notificationHandlers.delete(handler);
    };
  }

  /** Install a custom server-request handler. Without one, approval requests reject. */
  onRequest(handler: DeepseekRequestHandler): void {
    this.requestHandler = handler;
  }

  /** Notified when the transport closes or fails. Fires immediately when already closed. */
  onTransportClosed(handler: (error: Error) => void): () => void {
    this.transportClosedHandlers.add(handler);
    if (this.failure) {
      const failure = this.failure;
      queueMicrotask(() => handler(failure));
    }
    return () => {
      this.transportClosedHandlers.delete(handler);
    };
  }

  get isClosed(): boolean {
    return this.closing || this.failure !== undefined;
  }

  /** Send one JSON-RPC request and await its result. */
  request<T>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (this.failure) return Promise.reject(this.failure);
    if (!this.started) {
      return Promise.reject(
        new DeepseekTransportClosedError('DeepSeek transport has not been started')
      );
    }
    const id = this.nextId++;
    const limit = timeoutMs ?? this.options.requestTimeoutMs;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        reject(new DeepseekRpcTimeoutError(method, limit));
      }, limit);
      timer.unref?.();
      this.pending.set(id, {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      try {
        this.writeFrame({
          jsonrpc: JSONRPC_VERSION,
          id,
          method,
          ...(params === undefined ? {} : { params }),
        });
      } catch (error) {
        const pending = this.pending.get(id);
        if (pending) {
          this.pending.delete(id);
          clearTimeout(pending.timer);
        }
        reject(
          new DeepseekTransportClosedError(
            `DeepSeek request write failed: ${errorMessageOf(error)}`
          )
        );
      }
    });
  }

  initialize(params: InitializeParams): Promise<InitializeResult> {
    return this.request<InitializeResult>('initialize', params);
  }

  sessionPrompt(params: SessionPromptParams): Promise<SessionPromptResult> {
    return this.request<SessionPromptResult>(
      'session/prompt',
      params,
      SESSION_PROMPT_REQUEST_TIMEOUT_MS
    );
  }

  sessionQuery(params: SessionQueryParams): Promise<SessionQueryResult> {
    return this.request<SessionQueryResult>('session/query', params);
  }

  sessionResume(params: SessionResumeParams): Promise<Record<string, never>> {
    return this.request<Record<string, never>>('session/resume', params);
  }

  sessionWait(params: SessionWaitParams): Promise<Record<string, never>> {
    return this.request<Record<string, never>>('session/wait', params);
  }

  getWorkingDirectory(
    params: SessionWorkingDirectoryParams
  ): Promise<SessionWorkingDirectoryResult> {
    return this.request<SessionWorkingDirectoryResult>('session/working-directory/get', params);
  }

  setWorkingDirectory(
    params: SessionWorkingDirectorySetParams
  ): Promise<SessionWorkingDirectoryResult> {
    return this.request<SessionWorkingDirectoryResult>('session/working-directory/set', params);
  }

  shutdown(): Promise<Record<string, never>> {
    return this.request<Record<string, never>>(
      'shutdown',
      undefined,
      this.options.shutdownTimeoutMs
    );
  }

  /**
   * Close the child: protocol shutdown (short timeout, errors ignored), stdin EOF,
   * wait, SIGTERM, wait, SIGKILL. Idempotent; rejects remaining pending requests.
   */
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.closePromise = this.performClose();
    return this.closePromise;
  }

  private async performClose(): Promise<void> {
    if (!this.failure) {
      try {
        await this.shutdown();
      } catch {
        // Shutdown errors are ignored; the process is torn down below.
      }
    }
    this.failTransport(new DeepseekTransportClosedError('DeepSeek client closed'));
    try {
      this.child.stdin.end();
    } catch {
      // Best-effort EOF.
    }
    if (this.exited) return;
    if (await this.waitForExit(this.options.disposeEofGraceMs)) return;
    try {
      this.child.kill('SIGTERM');
    } catch {
      // Best-effort signal.
    }
    if (await this.waitForExit(this.options.disposeGraceMs)) return;
    try {
      this.child.kill('SIGKILL');
    } catch {
      // Best-effort signal.
    }
  }

  private waitForExit(timeoutMs: number): Promise<boolean> {
    if (this.exited) return Promise.resolve(true);
    if (timeoutMs <= 0) return Promise.resolve(false);
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve(false);
      }, timeoutMs);
      timer.unref?.();
      this.exitWaiters.push(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  private handleExit(code: number | null = null, signal: NodeJS.Signals | null = null): void {
    this.exited = true;
    for (const waiter of this.exitWaiters.splice(0)) waiter();
    for (const handler of [...this.exitHandlers]) {
      try {
        handler(code, signal);
      } catch {
        // Exit listeners must not break each other or transport teardown.
      }
    }
    this.failTransport(new DeepseekTransportClosedError('DeepSeek process exited'));
  }

  private failTransport(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    for (const handler of [...this.transportClosedHandlers]) {
      try {
        handler(error);
      } catch {
        // Transport-close listeners must not break each other.
      }
    }
  }

  private writeFrame(frame: Record<string, unknown>): void {
    if (this.failure) throw this.failure;
    this.child.stdin.write(`${JSON.stringify(frame)}\n`);
  }

  private writeResponseResult(id: unknown, result: unknown): void {
    try {
      this.writeFrame({ jsonrpc: JSONRPC_VERSION, id, result });
    } catch {
      // The transport is already closing; nothing to answer.
    }
  }

  private writeResponseError(id: unknown, code: number, message: string): void {
    try {
      this.writeFrame({ jsonrpc: JSONRPC_VERSION, id, error: { code, message } });
    } catch {
      // The transport is already closing; nothing to answer.
    }
  }

  private onStdoutData(text: string): void {
    if (text.length === 0) return;
    this.stdoutBuffer += text;
    if (Buffer.byteLength(this.stdoutBuffer, 'utf8') > this.options.maxLineBytes) {
      this.handleLineOverflow();
      return;
    }
    let newline = this.stdoutBuffer.indexOf('\n');
    while (newline !== -1) {
      const line = this.stdoutBuffer.slice(0, newline).replace(/\r$/, '');
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      this.handleLine(line);
      newline = this.stdoutBuffer.indexOf('\n');
    }
  }

  private handleLineOverflow(): void {
    this.stdoutBuffer = '';
    this.failTransport(
      new DeepseekTransportClosedError('DeepSeek frame exceeded the line buffer cap')
    );
    try {
      this.child.kill('SIGKILL');
    } catch {
      // Best-effort kill.
    }
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return; // Malformed lines are ignored.
    }
    if (!isRecord(parsed)) return;

    const hasId = parsed.id !== undefined && parsed.id !== null;
    const method = typeof parsed.method === 'string' ? parsed.method : undefined;
    if (method !== undefined && hasId) {
      void this.handleServerRequest(parsed.id, method, asRecord(parsed.params));
      return;
    }
    if (hasId && method === undefined) {
      this.handleResponse(parsed);
      return;
    }
    if (method !== undefined && !hasId) {
      this.dispatchNotification(method, asRecord(parsed.params));
    }
  }

  private handleResponse(frame: Record<string, unknown>): void {
    if (typeof frame.id !== 'number') return;
    const pending = this.pending.get(frame.id);
    if (!pending) return;
    this.pending.delete(frame.id);
    clearTimeout(pending.timer);

    if (isRecord(frame.error)) {
      const code = typeof frame.error.code === 'number' ? frame.error.code : undefined;
      const rawMessage =
        typeof frame.error.message === 'string' && frame.error.message.length > 0
          ? frame.error.message
          : `DeepSeek RPC error for ${pending.method}`;
      pending.reject(new DeepseekRpcError(code, this.redactText(rawMessage), frame.error.data));
      return;
    }
    pending.resolve(frame.result === undefined ? {} : frame.result);
  }

  private async handleServerRequest(
    id: unknown,
    method: string,
    params: Record<string, unknown>
  ): Promise<void> {
    try {
      let result: unknown;
      if (this.requestHandler) {
        result = await this.requestHandler(method, params);
      } else if (method === 'approval/request') {
        result = { outcome: 'rejected' } satisfies ApprovalRequestResult;
      } else {
        this.writeResponseError(id, -32601, `Method not found: ${method}`);
        return;
      }
      this.writeResponseResult(id, result);
    } catch (error) {
      const code =
        error instanceof DeepseekRpcError && error.code !== undefined ? error.code : -32603;
      this.writeResponseError(id, code, this.redactText(errorMessageOf(error)));
    }
  }

  private dispatchNotification(method: string, params: Record<string, unknown>): void {
    for (const handler of [...this.notificationHandlers]) {
      try {
        handler(method, params);
      } catch {
        // A notification listener fault must not break the transport.
      }
    }
  }

  private onStderrData(text: string): void {
    if (text.length === 0) return;
    this.stderrBuffer += text;
    let newline = this.stderrBuffer.indexOf('\n');
    while (newline !== -1) {
      const line = this.stderrBuffer.slice(0, newline).replace(/\r$/, '');
      this.stderrBuffer = this.stderrBuffer.slice(newline + 1);
      this.forwardStderr(line);
      newline = this.stderrBuffer.indexOf('\n');
    }
    if (this.stderrBuffer.length > STDERR_LINE_CAP) this.stderrBuffer = '';
  }

  private forwardStderr(line: string): void {
    if (!this.options.onStderr) return;
    const redacted = this.redactText(line);
    if (redacted.trim().length === 0) return;
    try {
      this.options.onStderr(redacted);
    } catch {
      // Diagnostics callbacks must not break the transport.
    }
  }

  private redactText(text: string): string {
    let result = text;
    for (const secret of this.options.redact) {
      result = result.split(secret).join('[redacted]');
    }
    return result;
  }
}
