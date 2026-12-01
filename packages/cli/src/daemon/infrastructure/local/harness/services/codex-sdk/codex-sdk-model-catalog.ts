/**
 * Codex model catalog adapter — discovers the models offered by the bundled
 * Codex runtime and projects them into Chatroom's canonical variant strings.
 *
 * Ownership (see the design at `memory/` and the Codex SDK harness guide):
 * - Codex owns live model availability. A non-empty `model/list` response from
 *   the runtime is authoritative for this daemon host whether upstream served it
 *   online, from cache, or from bundled data. It is not an entitlement or
 *   freshness guarantee.
 * - Chatroom owns the reasoning vocabulary and variant grammar. This module
 *   emits each visible model's plain id first, then only the advertised levels
 *   that exist in `CODEX_REASONING_LEVEL_VALUES` (in vocabulary order), never
 *   synthesizing `none`/`ultra`/`minimal`/`persistent`.
 * - Discovery failure/empty output is not published here: the refresh pipeline
 *   owns previous-snapshot and backend-fallback selection.
 *
 * Protocol: the runtime is spawned once as `codex app-server --listen stdio://`
 * and spoken to over newline-delimited JSON-RPC: `initialize` → `initialized`
 * notification → paginated `model/list`. The entire handshake-and-list
 * operation shares one 6 s deadline; the child is always torn down in a bounded
 * way. Only one request is outstanding at a time.
 */

import type { ChildProcess } from 'node:child_process';

import {
  CODEX_MODEL_VARIANT_COMBINATIONS,
  CODEX_REASONING_LEVEL_VALUES,
} from '@workspace/backend/src/domain/entities/harness/codex-sdk.model-variants.js';
import { prefixCatalogModels } from '@workspace/backend/src/domain/entities/harness/model-provider.js';
import {
  decodeModelVariant,
  encodeModelVariant,
  validateModelVariantParams,
} from '@workspace/backend/src/domain/entities/harness/model-variant.js';

import { getVersion } from '../../../../../../version.js';
import type { CLIAgentServiceDeps } from '../base-cli-agent-service.js';
import { withTimeout } from '../with-timeout.js';

/** External process port — the inherited spawn dependency, substitutable in tests. */
export type CodexModelCatalogProcessPort = Pick<CLIAgentServiceDeps, 'spawn'>;

/** The consumed subset of one `model/list` record. Unknown fields stay ignored. */
export interface CodexCatalogModel {
  model: string;
  hidden: boolean;
  supportedReasoningEfforts: readonly { reasoningEffort: string }[];
}

// ─── Bounds ──────────────────────────────────────────────────────────────────

/** Whole operation (handshake + every page) deadline. */
const DISCOVERY_TIMEOUT_MS = 6_000;
/** Per-`model/list` page size requested from the runtime. */
const PAGE_LIMIT = 100;
/** Maximum pages accepted before a non-terminal cursor fails discovery. */
const MAX_PAGES = 10;
/** Maximum raw records accepted across all pages. */
const MAX_RAW_RECORDS = 1_000;
/** Cumulative stdout bytes accepted. */
const MAX_STDOUT_BYTES = 2 * 1024 * 1024;
/** Maximum bytes in one complete or in-progress line. */
const MAX_LINE_BYTES = 1024 * 1024;
/** Maximum UTF-8 JSON bytes of the final provider-prefixed model array. */
const MAX_FINAL_BYTES = 256 * 1024;
/** Grace period for SIGTERM before escalating to SIGKILL, and for SIGKILL itself. */
const TERMINATE_GRACE_MS = 250;

const WARNING_PREFIX = '[codex-sdk] listModels failed';

// ─── Errors ──────────────────────────────────────────────────────────────────

type DiscoveryFailureCategory =
  | 'spawn'
  | 'streams'
  | 'protocol'
  | 'rpc'
  | 'exit'
  | 'stdin'
  | 'cursor'
  | 'limit'
  | 'validation'
  | 'timeout'
  | 'cleanup'
  | 'unexpected';

/** Internal, sanitized failure. The category is logged; the message never is. */
class CodexCatalogError extends Error {
  constructor(
    readonly category: DiscoveryFailureCategory,
    message: string
  ) {
    super(message);
    this.name = 'CodexCatalogError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Plain model id: nonempty, already trimmed, no variant brackets or control chars. */
function isPlainModelId(value: string): boolean {
  return value.length > 0 && value === value.trim() && !/[\[\]\u0000-\u001f\u007f]/.test(value);
}

/** Validate one consumed `model/list` record at the unknown JSON boundary. */
// fallow-ignore-next-line complexity
function parseCatalogRecord(value: unknown): CodexCatalogModel {
  if (!isRecord(value)) {
    throw new CodexCatalogError('validation', 'model record is not an object');
  }
  const { model, hidden, supportedReasoningEfforts } = value;
  if (typeof model !== 'string' || !isPlainModelId(model)) {
    throw new CodexCatalogError('validation', 'model record has an invalid model id');
  }
  if (typeof hidden !== 'boolean') {
    throw new CodexCatalogError('validation', 'model record has an invalid hidden flag');
  }
  if (!Array.isArray(supportedReasoningEfforts)) {
    throw new CodexCatalogError('validation', 'model record has invalid reasoning efforts');
  }
  const efforts = supportedReasoningEfforts.map((effort) => {
    if (!isRecord(effort) || typeof effort.reasoningEffort !== 'string') {
      throw new CodexCatalogError('validation', 'model record has an invalid reasoning effort');
    }
    return { reasoningEffort: effort.reasoningEffort };
  });
  return { model, hidden, supportedReasoningEfforts: efforts };
}

// ─── Pure projection ─────────────────────────────────────────────────────────

/**
 * Pure projection: visible catalog records → unprefixed canonical variant
 * strings. The plain model id is emitted first, then advertised efforts in
 * vocabulary order (excluding `none`, which stays a Chatroom no-override alias
 * rather than a synthesized choice). String dedup preserves first occurrence.
 */
// fallow-ignore-next-line unused-export complexity
export function expandCodexSdkModelCatalog(models: readonly CodexCatalogModel[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const record of models) {
    if (record.hidden) continue;
    // `model` is validated at the JSON boundary: nonempty, trimmed, plain.
    const advertised = new Set(
      record.supportedReasoningEfforts.map((effort) => effort.reasoningEffort)
    );
    const entries = [
      record.model,
      ...CODEX_REASONING_LEVEL_VALUES.filter(
        (level) => level !== 'none' && advertised.has(level)
      ).map((reasoning) => encodeModelVariant(record.model, { reasoning })),
    ];
    for (const entry of entries) {
      validateModelVariantParams(decodeModelVariant(entry), CODEX_MODEL_VARIANT_COMBINATIONS);
      if (!seen.has(entry)) {
        seen.add(entry);
        result.push(entry);
      }
    }
  }
  return result;
}

// ─── Discovery session ───────────────────────────────────────────────────────

interface PendingRequest {
  id: number;
  resolve: (result: unknown) => void;
  reject: (error: unknown) => void;
}

interface ListPage {
  records: CodexCatalogModel[];
  nextCursor: string | null;
}

/**
 * One spawned child plus its protocol state. A session is single-use: `run()`
 * performs the handshake and pagination, then `dispose()` tears the child down.
 */
class CodexDiscoverySession {
  private readonly child: ChildProcess;
  private stdout: NonNullable<ChildProcess['stdout']> | undefined;
  private stderr: NonNullable<ChildProcess['stderr']> | undefined;
  private stdin: NonNullable<ChildProcess['stdin']> | undefined;

  private pending: PendingRequest | undefined;
  private nextRequestId = 1;
  private disposed = false;
  private exited = false;
  private terminationConfirmed = false;
  private stdoutEnded = false;
  private failure: unknown;

  // Lifecycle handlers only latch a failure while discovery is still active.
  // During bounded teardown, an exit/EOF/stdin shutdown caused by our own
  // TERM/END is expected and must not invalidate an otherwise valid list.
  private readonly onExit = () => {
    this.exited = true;
    const error = new CodexCatalogError('exit', 'child exited');
    if (this.disposed) {
      this.rejectPending(error);
    } else {
      this.fail(error);
    }
  };
  private readonly onError = () => {
    // Child/stdout errors are genuine failure signals, not teardown noise, so
    // they latch even while disposal is settling pending work.
    this.fail(new CodexCatalogError('spawn', 'child process error'));
  };
  private readonly onStdoutEnd = () => {
    this.stdoutEnded = true;
    const error = new CodexCatalogError('exit', 'stdout ended');
    if (this.disposed) {
      this.rejectPending(error);
    } else {
      this.fail(error);
    }
  };
  private readonly onStdinError = () => {
    const error = new CodexCatalogError('stdin', 'stdin error');
    if (this.disposed) {
      this.rejectPending(error);
    } else {
      this.fail(error);
    }
  };

  private stdoutBytes = 0;
  private pendingLine = Buffer.alloc(0);

  constructor(executablePath: string, processPort: CodexModelCatalogProcessPort) {
    try {
      this.child = processPort.spawn(executablePath, ['app-server', '--listen', 'stdio://'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      });
    } catch {
      throw new CodexCatalogError('spawn', 'spawn threw');
    }
  }

  /**
   * Retain every available stream and install lifecycle/error handlers before
   * testing completeness, so a partially piped child still owns its surviving
   * pipes and exit events for teardown.
   */
  // fallow-ignore-next-line complexity
  attach(): void {
    this.stdin = this.child.stdin ?? undefined;
    this.stdout = this.child.stdout ?? undefined;
    this.stderr = this.child.stderr ?? undefined;
    this.child.on('error', this.onError);
    this.child.on('exit', this.onExit);
    this.child.on('close', this.onExit);
    this.stdout?.on('data', this.onStdoutData);
    this.stdout?.on('error', this.onError);
    this.stdout?.on('end', this.onStdoutEnd);
    this.stdin?.on('error', this.onStdinError);
    // Drain stderr without retaining or logging a single byte.
    this.stderr?.on('data', () => {});
    this.stderr?.on('error', () => {});
    if (!this.stdin || !this.stdout || !this.stderr) {
      const error = new CodexCatalogError('streams', 'missing piped stdio');
      this.fail(error);
      throw error;
    }
  }

  // fallow-ignore-next-line complexity
  private readonly onStdoutData = (chunk: Buffer | string) => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    this.stdoutBytes += buffer.length;
    if (this.stdoutBytes > MAX_STDOUT_BYTES) {
      this.fail(new CodexCatalogError('limit', 'stdout byte limit exceeded'));
      return;
    }
    this.pendingLine = Buffer.concat([this.pendingLine, buffer]);
    for (;;) {
      const newline = this.pendingLine.indexOf(0x0a);
      if (newline === -1) break;
      if (newline > MAX_LINE_BYTES) {
        this.fail(new CodexCatalogError('limit', 'line byte limit exceeded'));
        return;
      }
      const line = this.pendingLine.subarray(0, newline);
      this.pendingLine = this.pendingLine.subarray(newline + 1);
      this.handleLine(line.toString('utf8'));
      if (this.failure) return;
    }
    if (this.pendingLine.length > MAX_LINE_BYTES) {
      this.fail(new CodexCatalogError('limit', 'incomplete line byte limit exceeded'));
    }
  };

  // fallow-ignore-next-line complexity
  private handleLine(line: string): void {
    if (line.trim().length === 0) return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.fail(new CodexCatalogError('protocol', 'malformed JSON line'));
      return;
    }
    if (!isRecord(message)) return;
    const pending = this.pending;
    if (!pending) return;
    if (typeof message.id !== 'number' || message.id !== pending.id) {
      // Notification or an unmatched/unsolicited response id.
      return;
    }
    if (message.error !== undefined && message.error !== null) {
      this.fail(new CodexCatalogError('rpc', 'rpc error'));
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(message, 'result')) {
      this.fail(new CodexCatalogError('protocol', 'response without result'));
      return;
    }
    this.pending = undefined;
    pending.resolve(message.result);
  }

  private fail(error: unknown): void {
    if (!this.failure) this.failure = error;
    this.rejectPending(error);
  }

  private rejectPending(error: unknown): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    pending.reject(error);
  }

  /** Internal session assertion: propagate the latched failure, if any. */
  throwIfFailed(): void {
    if (this.failure !== undefined) throw this.failure;
  }

  // fallow-ignore-next-line complexity
  private request(method: string, params: unknown): Promise<unknown> {
    if (this.failure) return Promise.reject(this.failure);
    if (this.disposed) {
      return Promise.reject(new CodexCatalogError('cleanup', 'session disposed'));
    }
    if (this.pending) {
      return Promise.reject(new CodexCatalogError('protocol', 'overlapping request'));
    }
    if (this.exited || this.stdoutEnded) {
      return Promise.reject(new CodexCatalogError('exit', 'child is not running'));
    }
    const id = this.nextRequestId++;
    return new Promise<unknown>((resolve, reject) => {
      this.pending = { id, resolve, reject };
      const stdin = this.stdin;
      if (!stdin) {
        const error = new CodexCatalogError('streams', 'stdin unavailable');
        this.pending = undefined;
        this.fail(error);
        reject(error);
        return;
      }
      try {
        stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      } catch {
        const error = new CodexCatalogError('stdin', 'write failed');
        this.pending = undefined;
        this.fail(error);
        reject(error);
      }
    });
  }

  // fallow-ignore-next-line complexity
  private notify(method: string): void {
    if (this.failure || this.disposed) {
      throw this.failure ?? new CodexCatalogError('cleanup', 'session disposed');
    }
    const stdin = this.stdin;
    if (!stdin) {
      throw new CodexCatalogError('streams', 'stdin unavailable');
    }
    try {
      stdin.write(`${JSON.stringify({ method })}\n`);
    } catch {
      const error = new CodexCatalogError('stdin', 'write failed');
      this.fail(error);
      throw error;
    }
  }

  // fallow-ignore-next-line complexity
  private parseListPage(result: unknown): ListPage {
    if (!isRecord(result)) {
      throw new CodexCatalogError('protocol', 'model/list result is not an object');
    }
    if (!Array.isArray(result.data)) {
      throw new CodexCatalogError('protocol', 'model/list data is not an array');
    }
    const nextCursor = result.nextCursor;
    if (nextCursor !== null && typeof nextCursor !== 'string') {
      throw new CodexCatalogError('protocol', 'model/list nextCursor is invalid');
    }
    // Validate every raw record, including hidden ones, before projection.
    const records = result.data.map(parseCatalogRecord);
    return { records, nextCursor };
  }

  /** Handshake, then collect every page. Rejects on any protocol failure. */
  // fallow-ignore-next-line complexity
  async run(): Promise<CodexCatalogModel[]> {
    await this.request('initialize', {
      clientInfo: { name: 'chatroom', title: 'Chatroom', version: getVersion() },
      capabilities: null,
    });
    // A response can resolve and a later line in the same chunk can still fail;
    // inspect the latch before acting on the resolved value.
    this.throwIfFailed();
    this.notify('initialized');

    const records: CodexCatalogModel[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 1; ; page++) {
      if (this.disposed) {
        throw new CodexCatalogError('cleanup', 'session disposed');
      }
      const params =
        cursor === undefined
          ? { limit: PAGE_LIMIT, includeHidden: false }
          : { limit: PAGE_LIMIT, includeHidden: false, cursor };
      const result = await this.request('model/list', params);
      this.throwIfFailed();
      const listPage = this.parseListPage(result);
      records.push(...listPage.records);
      if (records.length > MAX_RAW_RECORDS) {
        throw new CodexCatalogError('limit', 'record limit exceeded');
      }
      if (listPage.nextCursor === null) break;
      if (seenCursors.has(listPage.nextCursor)) {
        throw new CodexCatalogError('cursor', 'repeated cursor');
      }
      seenCursors.add(listPage.nextCursor);
      if (page >= MAX_PAGES) {
        throw new CodexCatalogError('cursor', 'non-terminal cursor on last allowed page');
      }
      cursor = listPage.nextCursor;
    }
    this.throwIfFailed();
    return records;
  }

  /** Bounded teardown. Returns whether the child exit was confirmed. */
  // fallow-ignore-next-line complexity
  async dispose(): Promise<boolean> {
    if (this.disposed) return this.terminationConfirmed;
    this.disposed = true;
    // Active handlers stay installed for the whole bounded teardown; data
    // validation keeps working, while lifecycle noise caused by our own TERM
    // or stdin-end is not latched as a new discovery failure.
    this.rejectPending(new CodexCatalogError('cleanup', 'session disposed'));

    try {
      try {
        this.stdin?.end();
      } catch {
        // Best effort: the child may already have closed its stdin.
      }

      // Re-check before every signal: a synchronous TERM exit, or an exit
      // observed while waiting, must not be followed by an escalation.
      if (!this.exited) {
        try {
          this.child.kill('SIGTERM');
        } catch {
          // A concurrent exit is not an error.
        }
        await this.waitForExit(TERMINATE_GRACE_MS);
      }
      if (!this.exited) {
        try {
          this.child.kill('SIGKILL');
        } catch {
          // A concurrent exit is not an error.
        }
        await this.waitForExit(TERMINATE_GRACE_MS);
      }

      this.terminationConfirmed = this.exited;
    } finally {
      // Release retained pipes and listeners even if teardown itself failed.
      this.detach();
      this.destroyStreams();
    }
    return this.terminationConfirmed;
  }

  private waitForExit(ms: number): Promise<void> {
    if (this.exited) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.child.off('exit', finish);
        this.child.off('close', finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      this.child.once('exit', finish);
      this.child.once('close', finish);
    });
  }

  private detach(): void {
    this.child.off('error', this.onError);
    this.child.off('exit', this.onExit);
    this.child.off('close', this.onExit);
    this.stdout?.off('data', this.onStdoutData);
    this.stdout?.off('error', this.onError);
    this.stdout?.off('end', this.onStdoutEnd);
    this.stdin?.off('error', this.onStdinError);
    // stderr listeners are anonymous drains; this session owns the stream.
    this.stderr?.removeAllListeners('data');
    this.stderr?.removeAllListeners('error');
  }

  private destroyStreams(): void {
    // `destroy()` is idempotent and safe after the child already closed them.
    this.stdout?.destroy();
    this.stderr?.destroy();
    this.stdin?.destroy();
  }
}

// ─── Failsafe helpers ────────────────────────────────────────────────────────

function categorize(error: unknown): DiscoveryFailureCategory {
  if (error instanceof CodexCatalogError) return error.category;
  if (error instanceof Error && /timed out/.test(error.message)) return 'timeout';
  return 'unexpected';
}

/** Provider-prefix exactly once, validate, dedupe, then enforce the size bound. */
function finalizeCatalog(records: readonly CodexCatalogModel[]): string[] {
  const expanded = expandCodexSdkModelCatalog(records);
  const prefixed = prefixCatalogModels('openai', expanded);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of prefixed) {
    validateModelVariantParams(decodeModelVariant(entry), CODEX_MODEL_VARIANT_COMBINATIONS);
    if (!seen.has(entry)) {
      seen.add(entry);
      result.push(entry);
    }
  }
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > MAX_FINAL_BYTES) {
    throw new CodexCatalogError('limit', 'final catalog byte limit exceeded');
  }
  return result;
}

/**
 * Discover the bundled runtime's model list. Returns canonical
 * provider-prefixed strings, or `[]` on any operational, protocol, validation
 * or cleanup failure (one sanitized warning, no retry).
 *
 * Ordering is collect → clean up → decide. Data parsing stays installed until
 * `dispose()` detaches, so a failure that lands after the final response or
 * during teardown still wins; models are never published before teardown and
 * the final latch check complete.
 */
// fallow-ignore-next-line complexity
export async function fetchCodexSdkModelCatalog(
  executablePath: string,
  processPort: CodexModelCatalogProcessPort
): Promise<string[]> {
  let session: CodexDiscoverySession | undefined;
  let models: string[] = [];
  let failure: unknown;
  let cleanupFailed = false;
  try {
    const operation = (async () => {
      session = new CodexDiscoverySession(executablePath, processPort);
      session.attach();
      return await session.run();
    })();
    // The race may abandon `operation` on timeout; keep its rejection handled.
    operation.catch(() => {});

    const records = await withTimeout(operation, DISCOVERY_TIMEOUT_MS, 'Codex model discovery');
    models = finalizeCatalog(records);
  } catch (error) {
    failure = error;
  } finally {
    if (session) {
      try {
        cleanupFailed = !(await session.dispose());
      } catch {
        cleanupFailed = true;
      }
    }
  }

  // Parsing remained active through disposal: inspect the latch only now.
  try {
    session?.throwIfFailed();
  } catch (error) {
    failure ??= error;
  }

  if (failure !== undefined || cleanupFailed) {
    const categories = failure !== undefined ? [categorize(failure)] : [];
    if (cleanupFailed && !categories.includes('cleanup')) categories.push('cleanup');
    console.warn(`${WARNING_PREFIX}: ${categories.join('; ')}`);
    return [];
  }
  return models;
}
