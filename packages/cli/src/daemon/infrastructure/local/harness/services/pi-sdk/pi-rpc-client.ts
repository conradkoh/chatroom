/**
 * PiRpcClient — Pi's documented strict-JSONL RPC over one child process.
 *
 * A breakout room runs `pi --mode rpc --no-session` inside its container, so this client talks to
 * the `docker exec -i` child exactly the way Pi's own `RpcClient` talks to a local `node` child.
 * The facts come from Pi 1.7.0's own docs (`docs/rpc.md`, `rpc-commands.md`,
 * `rpc-extension-ui.md`, `json.md`):
 *
 * - framing is LF-only; `readline` is wrong because it also splits on U+2028/U+2029, which are
 *   valid inside JSON strings;
 * - responses correlate by `id`; command handling is asynchronous;
 * - a successful `prompt` response means accepted, not completed (`agent_settled` closes the run);
 * - dialog UI methods block until an `extension_ui_response`; a room always cancels them.
 */

import type { Readable, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

import type {
  JsonAgentSessionEvent,
  RpcCommand,
  RpcExtensionUIRequest,
  RpcResponse,
  RpcSessionState,
} from '@earendil-works/pi-coding-agent';

import { withTimeout } from '../with-timeout.js';

/** The `docker exec -i` child (or a test double) this client speaks to. */
export interface PiRpcChild {
  pid?: number | undefined;
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  on(
    event: 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void
  ): unknown;
}

/** A successful command response. `request` rejects for `success: false`. */
type PiRpcSuccess = Extract<RpcResponse, { success: true }>;

/** Methods that block until an `extension_ui_response`; every other method is fire-and-forget. */
const DIALOG_UI_METHODS: readonly string[] = ['select', 'confirm', 'input', 'editor'];

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const STDERR_TAIL_LINES = 20;

/**
 * Splits a byte stream into records on LF only, stripping one optional preceding CR.
 *
 * Deliberately not `readline`: readline also splits on U+2028 and U+2029, which are valid inside
 * JSON strings and would corrupt a record.
 */
function createLfRecordReader(onRecord: (record: string) => void): {
  push(chunk: Buffer | string): void;
  end(): void;
} {
  const decoder = new StringDecoder('utf8');
  let buffer = '';

  const emit = (line: string) => onRecord(line.endsWith('\r') ? line.slice(0, -1) : line);

  return {
    push(chunk: Buffer | string): void {
      const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
      // Only newly decoded text is scanned, so a long record arriving in many chunks is not rescanned.
      let start = 0;
      for (let newline = text.indexOf('\n'); newline !== -1; newline = text.indexOf('\n', start)) {
        emit(buffer + text.slice(start, newline));
        buffer = '';
        start = newline + 1;
      }
      buffer += text.slice(start);
    },
    end(): void {
      const rest = buffer + decoder.end();
      buffer = '';
      if (rest.length > 0) emit(rest);
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** One JSON object from stdout, or undefined. Stdout is protocol-only, so anything else is dropped. */
function parseRecord(record: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(record);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

interface PendingRequest {
  resolve: (response: PiRpcSuccess) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class PiRpcClient {
  private readonly child: PiRpcChild;
  private readonly requestTimeoutMs: number;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly eventListeners: ((event: JsonAgentSessionEvent) => void)[] = [];
  private readonly stderrListeners: ((line: string) => void)[] = [];
  private readonly stderrTail: string[] = [];
  private readonly detach: () => void;
  private requestSeq = 0;
  private closed = false;
  private exitError: Error | undefined;

  constructor(child: PiRpcChild, options?: { requestTimeoutMs?: number | undefined }) {
    this.child = child;
    this.requestTimeoutMs = options?.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

    const stdoutReader = createLfRecordReader((record) => this.handleRecord(record));
    const onStdoutData = (chunk: Buffer | string) => stdoutReader.push(chunk);
    const onStdoutEnd = () => stdoutReader.end();
    child.stdout.on('data', onStdoutData);
    child.stdout.on('end', onStdoutEnd);

    const stderrReader = createLfRecordReader((line) => this.handleStderrLine(line));
    const onStderrData = (chunk: Buffer | string) => stderrReader.push(chunk);
    const onStderrEnd = () => stderrReader.end();
    child.stderr.on('data', onStderrData);
    child.stderr.on('end', onStderrEnd);

    this.detach = () => {
      child.stdout.off('data', onStdoutData);
      child.stdout.off('end', onStdoutEnd);
      child.stderr.off('data', onStderrData);
      child.stderr.off('end', onStderrEnd);
    };

    // A write to a child that has already gone away emits `error` on stdin. Without a listener that
    // is an uncaught exception in the daemon, so the failure is surfaced to the waiting commands.
    child.stdin.on('error', (err: Error) => this.rejectPending(toError(err)));
    child.on('exit', (code, signal) => this.handleExit(code, signal));
  }

  /** The live session's state. Its `sessionId` is the room's harness session id. */
  async getState(): Promise<RpcSessionState> {
    const response = await this.request({ type: 'get_state' });
    if (response.command !== 'get_state') {
      throw new Error(`pi rpc answered get_state with ${response.command}`);
    }
    return response.data;
  }

  /**
   * Sends one prompt and resolves when Pi has no remaining automatic work for it: retries,
   * overflow recovery, compaction and queued messages are all finished by then. A prompt Pi reports
   * as `handled` starts no run, so it resolves at once.
   */
  async promptAndSettle(text: string, timeoutMs: number): Promise<void> {
    let settle: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    // Subscribe before sending: a fast completion must not be missed.
    const unsubscribe = this.onEvent((event) => {
      if (event.type === 'agent_settled') settle();
    });
    try {
      const response = await this.request({ type: 'prompt', message: text });
      if (response.command !== 'prompt') {
        throw new Error(`pi rpc answered prompt with ${response.command}`);
      }
      if (response.data.disposition === 'handled') return;
      await withTimeout(settled, timeoutMs, 'pi rpc prompt');
    } finally {
      unsubscribe();
    }
  }

  /** Asks Pi to abort the current operation; Pi responds once the session is idle. */
  async abort(timeoutMs: number): Promise<void> {
    const response = await withTimeout(this.request({ type: 'abort' }), timeoutMs, 'pi rpc abort');
    if (response.command !== 'abort') {
      throw new Error(`pi rpc answered abort with ${response.command}`);
    }
  }

  /** Streams session events. Returns an unsubscribe. */
  onEvent(listener: (event: JsonAgentSessionEvent) => void): () => void {
    this.eventListeners.push(listener);
    return () => {
      const index = this.eventListeners.indexOf(listener);
      if (index !== -1) this.eventListeners.splice(index, 1);
    };
  }

  /** Streams Pi's stderr diagnostics, one LF-delimited line at a time. */
  onStderrLine(listener: (line: string) => void): () => void {
    this.stderrListeners.push(listener);
    return () => {
      const index = this.stderrListeners.indexOf(listener);
      if (index !== -1) this.stderrListeners.splice(index, 1);
    };
  }

  /**
   * Ends Pi's stdin. Pi shuts down in order once its work is finished, and the `docker exec` child
   * exits with it. Stdout and stderr stay drained until that exit: an undrained pipe would block Pi
   * mid-shutdown. Pending requests are rejected, since nothing will answer them after this.
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.child.stdin.end();
    this.rejectPending(new Error('pi rpc client closed'));
  }

  /** Sends one command and resolves with its successful response. */
  async request(command: RpcCommand): Promise<PiRpcSuccess> {
    this.assertOpen();
    const id = `pi-rpc-${++this.requestSeq}`;
    const response = this.track(id, command.type);
    try {
      this.writeRecord({ ...command, id });
    } catch (err) {
      this.failPending(id, toError(err));
    }
    return response;
  }

  private assertOpen(): void {
    if (this.exitError) throw this.exitError;
    if (this.closed) throw new Error('pi rpc client is closed');
  }

  /** Registers a pending request; it rejects on its own deadline if Pi never answers. */
  private track(id: string, commandType: string): Promise<PiRpcSuccess> {
    return new Promise<PiRpcSuccess>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `pi rpc ${commandType} timed out after ${this.requestTimeoutMs}ms${this.stderrSuffix()}`
          )
        );
      }, this.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
    });
  }

  private failPending(id: string, error: Error): void {
    this.settlePending(id, (entry) => entry.reject(error));
  }

  private writeRecord(record: unknown): void {
    this.child.stdin.write(`${JSON.stringify(record)}\n`);
  }

  private handleRecord(record: string): void {
    const parsed = parseRecord(record);
    if (parsed === undefined) return;
    if (parsed['type'] === 'response') {
      this.settleRequest(parsed as RpcResponse);
    } else if (parsed['type'] === 'extension_ui_request') {
      this.answerDialog(parsed as RpcExtensionUIRequest);
    } else {
      this.dispatchEvent(parsed as JsonAgentSessionEvent);
    }
  }

  private dispatchEvent(event: JsonAgentSessionEvent): void {
    if (this.exitError) return;
    for (const listener of [...this.eventListeners]) listener(event);
  }

  private settleRequest(response: RpcResponse): void {
    // A parse failure comes back with no id, and a response to a timed-out command is stale.
    if (response.id === undefined) return;
    if (response.success) {
      this.settlePending(response.id, (entry) => entry.resolve(response));
    } else {
      this.settlePending(response.id, (entry) =>
        entry.reject(new Error(`pi rpc ${response.command} failed: ${response.error}`))
      );
    }
  }

  private settlePending(id: string, settle: (entry: PendingRequest) => void): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    settle(entry);
  }

  /** A room has no user: every dialog method is cancelled, fire-and-forget methods are ignored. */
  private answerDialog(request: RpcExtensionUIRequest): void {
    if (!DIALOG_UI_METHODS.includes(request.method)) return;
    this.writeRecord({ type: 'extension_ui_response', id: request.id, cancelled: true });
  }

  private handleStderrLine(line: string): void {
    if (line.trim().length === 0) return;
    this.stderrTail.push(line);
    if (this.stderrTail.length > STDERR_TAIL_LINES) this.stderrTail.shift();
    for (const listener of [...this.stderrListeners]) listener(line);
  }

  private handleExit(code: number | null, signal: NodeJS.Signals | null): void {
    const error = new Error(
      `pi rpc process exited (code=${code} signal=${signal})${this.stderrSuffix()}`
    );
    this.exitError = error;
    this.detach();
    this.rejectPending(error);
  }

  private rejectPending(error: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  private stderrSuffix(): string {
    return this.stderrTail.length > 0 ? ` — stderr: ${this.stderrTail.join(' | ')}` : '';
  }
}
