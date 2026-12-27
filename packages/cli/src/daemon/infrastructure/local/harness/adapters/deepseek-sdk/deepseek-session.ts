// fallow-ignore-file complexity unused-class-member
/**
 * DeepseekSdkSession — one direct-harness session bound to one `dsh --profile sdk`
 * child process. Emits `message.part.delta` per assistant text/reasoning block and
 * `session.idle` after a successful turn settles.
 */

import type {
  DirectHarnessSession,
  DirectHarnessSessionEvent,
  PromptInput,
} from '../../../../../domain/entities/direct-harness-session.js';
import type { OpenCodeSessionId } from '../../../../../domain/entities/harness-session.js';
import {
  deepseekRoutesEqual,
  parseDeepseekModel,
  type DeepseekRoute,
} from '../../services/deepseek-sdk/deepseek-model-catalog.js';
import type { DeepseekRpcClient } from '../../services/deepseek-sdk/deepseek-rpc-client.js';

const FIXED_MODEL_ERROR =
  'DeepSeek fixes the model and reasoning level when a session starts; start a new session to change it';
const DEFAULT_PROMPT_TIMEOUT_MS = 3_600_000;

interface ActivePrompt {
  resolve: () => void;
  reject: (error: Error) => void;
  settled: boolean;
  sawSuccessTurnEnd: boolean;
  sawIdleAfterPrompt: boolean;
  reasonKind: string | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
}

/** One terminal outcome of a prompt turn, reported through `onTurnSettled`. */
export interface DeepseekTurnSettlement {
  readonly status: 'completed' | 'failed' | 'aborted' | 'timed_out';
  readonly reasonKind: string;
  readonly error?: string | undefined;
}

/** One runtime tool event: the tool call with its name when present, or its result. */
export interface DeepseekToolActivity {
  readonly kind: 'call' | 'result';
  readonly toolName?: string | undefined;
}

/** Optional main-room lifecycle callbacks. Direct-harness sessions omit them. */
export interface DeepseekSessionCallbacks {
  readonly onAssistantMessage?: ((info: { messageId: string }) => void) | undefined;
  readonly onToolActivity?: ((info: DeepseekToolActivity) => void) | undefined;
  /** Raw `system/message` payload from the runtime; the caller validates its shape. */
  readonly onSystemMessage?: ((message: unknown) => void) | undefined;
  readonly onTurnSettled?: ((settlement: DeepseekTurnSettlement) => void) | undefined;
}

export interface DeepseekSdkSessionOptions {
  readonly opencodeSessionId: OpenCodeSessionId;
  readonly sessionTitle: string;
  readonly route: DeepseekRoute;
  readonly client: DeepseekRpcClient;
  readonly onClose?: ((sessionId: string) => void) | undefined;
  readonly promptTimeoutMs?: number | undefined;
  readonly callbacks?: DeepseekSessionCallbacks | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class DeepseekSdkSession implements DirectHarnessSession {
  readonly opencodeSessionId: OpenCodeSessionId;

  private _sessionTitle: string;
  get sessionTitle(): string {
    return this._sessionTitle;
  }

  private readonly route: DeepseekRoute;
  private readonly client: DeepseekRpcClient;
  private readonly onClose?: ((sessionId: string) => void) | undefined;
  private readonly promptTimeoutMs: number;
  private readonly callbacks: DeepseekSessionCallbacks;
  private readonly listeners = new Set<(event: DirectHarnessSessionEvent) => void>();
  private unsubNotification?: (() => void) | undefined;
  private unsubTransportClosed?: (() => void) | undefined;
  private closed = false;
  private activePrompt: ActivePrompt | undefined;
  /** Set after a failed turn: the next `idle` status resets the session instead of settling a prompt. */
  private awaitIdleReset = false;

  constructor(options: DeepseekSdkSessionOptions) {
    this.opencodeSessionId = options.opencodeSessionId;
    this._sessionTitle = options.sessionTitle;
    this.route = options.route;
    this.client = options.client;
    this.onClose = options.onClose;
    this.promptTimeoutMs = options.promptTimeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS;
    this.callbacks = options.callbacks ?? {};
    this.unsubNotification = this.client.onNotification((method, params) => {
      this.handleNotification(method, params);
    });
    this.unsubTransportClosed = this.client.onTransportClosed((error) => {
      this.handleTransportClosed(error);
    });
  }

  setTitle(title: string): void {
    this._sessionTitle = title;
  }

  onEvent(listener: (event: DirectHarnessSessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  get pid(): number | undefined {
    return this.client.pid;
  }

  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): () => void {
    return this.client.onExit(listener);
  }

  /** Start one prompt and resolve after the runtime accepts the prompt receipt. */
  async startPrompt(input: PromptInput): Promise<void> {
    await this.startPromptInternal(input);
  }

  async prompt(input: PromptInput): Promise<void> {
    const { completion } = await this.startPromptInternal(input);
    await completion;
  }

  private async startPromptInternal(input: PromptInput): Promise<{ completion: Promise<void> }> {
    if (this.closed) throw new Error('DeepSeek session is closed');
    this.assertRouteMatches(input);

    const text = input.parts.map((part) => part.text).join('\n');
    if (text.trim().length === 0) throw new Error('DeepSeek prompt text is empty');
    if (this.activePrompt && !this.activePrompt.settled) {
      throw new Error('DeepSeek session already has an active prompt');
    }
    this.activePrompt = undefined;

    const completion = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const active = this.activePrompt;
        if (!active || active.settled) return;
        active.settled = true;
        if (active.timer) clearTimeout(active.timer);
        this.activePrompt = undefined;
        this.notifyTurnSettled({
          status: 'timed_out',
          reasonKind: 'timed_out',
          error: 'DeepSeek prompt timed out',
        });
        reject(new Error('DeepSeek prompt timed out'));
      }, this.promptTimeoutMs);
      timer.unref?.();
      this.activePrompt = {
        resolve,
        reject,
        settled: false,
        sawSuccessTurnEnd: false,
        sawIdleAfterPrompt: false,
        reasonKind: undefined,
        timer,
      };
    });
    // Mark the completion handled until the caller awaits it, so an early turn failure
    // cannot surface as an unhandled rejection.
    completion.catch(() => undefined);

    try {
      await this.client.sessionPrompt({
        sessionId: this.opencodeSessionId,
        contentBlocks: [{ type: 'text', text }],
      });
    } catch (error) {
      this.rejectActivePrompt(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
    return { completion };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.unsubNotification?.();
    this.unsubTransportClosed?.();
    this.unsubNotification = undefined;
    this.unsubTransportClosed = undefined;

    const active = this.activePrompt;
    this.activePrompt = undefined;
    if (active && !active.settled) {
      active.settled = true;
      if (active.timer) clearTimeout(active.timer);
      active.reject(new Error('DeepSeek session closed'));
    }
    try {
      await this.client.close();
    } catch {
      // Best-effort process teardown.
    }
    this.onClose?.(this.opencodeSessionId);
    this.listeners.clear();
  }

  private assertRouteMatches(input: PromptInput): void {
    if (!input.model) return;
    const requested = parseDeepseekModel(`${input.model.providerID}/${input.model.modelID}`);
    if (!deepseekRoutesEqual(requested, this.route)) {
      throw new Error(FIXED_MODEL_ERROR);
    }
  }

  private handleNotification(method: string, params: Record<string, unknown>): void {
    if (this.closed) return;
    if (method === 'session.event') {
      if (params.sessionId !== this.opencodeSessionId) return;
      const event = params.event;
      if (!isRecord(event)) return;
      this.handleSessionEvent(event);
      return;
    }
    if (method === 'session.status') {
      if (params.sessionId !== this.opencodeSessionId) return;
      const status = params.status;
      if (status === 'idle' || status === 'running') this.handleStatus(status);
    }
  }

  private handleSessionEvent(event: Record<string, unknown>): void {
    const type = typeof event.type === 'string' ? event.type : undefined;
    const data = isRecord(event.data) ? event.data : {};
    if (type === 'system/message') {
      this.invokeCallback(() => this.callbacks.onSystemMessage?.(data.message));
      return;
    }
    if (type === 'tool/call') {
      const name = typeof data.name === 'string' && data.name.length > 0 ? data.name : undefined;
      this.invokeCallback(() =>
        this.callbacks.onToolActivity?.({ kind: 'call', ...(name ? { toolName: name } : {}) })
      );
      return;
    }
    if (type === 'tool/result') {
      this.invokeCallback(() => this.callbacks.onToolActivity?.({ kind: 'result' }));
      return;
    }
    if (type === 'assistant/message') {
      this.emitAssistantMessage(data.message);
      return;
    }
    if (type === 'turn/end') {
      this.handleTurnEnd(data.reason);
    }
  }

  private emitAssistantMessage(message: unknown): void {
    if (!isRecord(message)) return;
    const messageId =
      typeof message.id === 'string' && message.id.length > 0 ? message.id : undefined;
    if (!messageId) return;
    this.invokeCallback(() => this.callbacks.onAssistantMessage?.({ messageId }));
    const content = message.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (!isRecord(block)) continue;
      const blockType = block.type;
      if (blockType !== 'text' && blockType !== 'reasoning') continue;
      const text = typeof block.text === 'string' ? block.text : '';
      if (text.length === 0) continue;
      this.emit({
        type: 'message.part.delta',
        payload: { messageID: messageId, delta: text, partType: blockType },
        timestamp: Date.now(),
      });
    }
  }

  private handleTurnEnd(reason: unknown): void {
    const active = this.activePrompt;
    if (!active || active.settled) return;
    const kind = isRecord(reason) && typeof reason.kind === 'string' ? reason.kind : undefined;
    if (kind === 'completed' || kind === 'max-tokens') {
      active.reasonKind = kind;
      active.sawSuccessTurnEnd = true;
      this.trySettleActivePrompt();
      return;
    }
    const message = this.turnFailureMessage(kind, reason);
    this.notifyTurnSettled({
      status: kind === 'aborted' ? 'aborted' : 'failed',
      reasonKind: kind ?? 'unknown',
      error: message,
    });
    this.rejectActivePrompt(new Error(message), { awaitIdleReset: true });
  }

  private turnFailureMessage(kind: string | undefined, reason: unknown): string {
    if (kind === 'error') {
      const failure = isRecord(reason) && isRecord(reason.error) ? reason.error : undefined;
      const message =
        failure && typeof failure.message === 'string' && failure.message.length > 0
          ? failure.message
          : 'unknown provider error';
      return `DeepSeek turn failed: ${message}`;
    }
    if (kind === 'aborted') return 'DeepSeek turn was aborted.';
    if (kind === 'blocked') return 'DeepSeek turn was blocked.';
    if (kind === 'interrupted') return 'DeepSeek turn was interrupted.';
    return `DeepSeek turn ended with reason "${kind ?? 'unknown'}".`;
  }

  private handleStatus(status: 'idle' | 'running'): void {
    if (status !== 'idle') return;
    if (this.awaitIdleReset) {
      this.awaitIdleReset = false;
      if (this.activePrompt?.settled) this.activePrompt = undefined;
      return;
    }
    const active = this.activePrompt;
    if (!active || active.settled) return;
    active.sawIdleAfterPrompt = true;
    this.trySettleActivePrompt();
  }

  private trySettleActivePrompt(): void {
    const active = this.activePrompt;
    if (!active || active.settled) return;
    if (!active.sawSuccessTurnEnd || !active.sawIdleAfterPrompt) return;
    active.settled = true;
    if (active.timer) clearTimeout(active.timer);
    this.activePrompt = undefined;
    this.notifyTurnSettled({
      status: 'completed',
      reasonKind: active.reasonKind ?? 'completed',
    });
    this.emit({ type: 'session.idle', payload: {}, timestamp: Date.now() });
    active.resolve();
  }

  private notifyTurnSettled(settlement: DeepseekTurnSettlement): void {
    this.invokeCallback(() => this.callbacks.onTurnSettled?.(settlement));
  }

  private invokeCallback(call: () => void): void {
    try {
      call();
    } catch {
      // A callback fault must not break the transport or turn settlement.
    }
  }

  private rejectActivePrompt(error: Error, options?: { awaitIdleReset?: boolean }): void {
    if (options?.awaitIdleReset) this.awaitIdleReset = true;
    const active = this.activePrompt;
    if (!active || active.settled) return;
    active.settled = true;
    if (active.timer) clearTimeout(active.timer);
    active.reject(error);
  }

  private handleTransportClosed(error: Error): void {
    if (this.closed) return;
    this.rejectActivePrompt(
      new Error(`DeepSeek process exited before the turn completed: ${error.message}`)
    );
  }

  private emit(event: DirectHarnessSessionEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // A session event listener fault must not break the transport.
      }
    }
  }
}
