// fallow-ignore-file unused-file
// The five template commands import this module in the next commit; the
// resolver lands first so its tests fix the fallback contract.
/**
 * CLI template resolver port.
 *
 * One place owns the timeout, the kill switch, the fallback, and the error
 * classification for runtime template resolution. The commands stay thin:
 * they pass a request and a bundled renderer, then print the result.
 *
 * The bundled renderer remains the offline fallback. A transport failure, a
 * timeout, a malformed response, or an older backend never fails the command.
 * An `invalid` response is a real user error and is rethrown.
 */

import type {
  CliTemplateRequest,
  CliTemplateResponse,
} from '@workspace/backend/prompts/cli/templates/contract.js';

export type CliTemplateSource = 'backend' | 'bundled';

/** The port a test substitutes; the Convex adapter is the production implementation. */
export interface CliTemplateBackend {
  fetchTemplate(request: CliTemplateRequest): Promise<CliTemplateResponse>;
}

/** A backend refusal the user must see; never replace it with stale bundled text. */
// fallow-ignore-next-line unused-export
export class CliTemplateInvalidError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'CliTemplateInvalidError';
  }
}

export interface ResolveCliTemplateOptions {
  backend: CliTemplateBackend;
  /** Render the bundled copy. May throw the renderer's own user-facing error. */
  bundled: () => string | null;
  /** `bundled` makes no backend call. Defaults to `backend`. */
  source?: CliTemplateSource | undefined;
  /** Defaults to 3000 ms. */
  timeoutMs?: number | undefined;
  /** Called once when a transport-level failure falls back to the bundled copy. */
  onFallback?: ((reason: unknown) => void) | undefined;
}

const DEFAULT_TIMEOUT_MS = 3000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`The template request timed out after ${timeoutMs} ms.`)),
      timeoutMs
    );
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// One branch per declared response shape is the point of the guard: an unknown
// shape must fall back rather than reach a command as a typed response.
// fallow-ignore-next-line complexity
function isCliTemplateResponse(value: unknown): value is CliTemplateResponse {
  if (!isRecord(value)) return false;
  if (value.status === 'ok') return typeof value.text === 'string';
  if (value.status !== 'invalid') return value.status === 'none';
  return typeof value.code === 'string' && typeof value.message === 'string';
}

/** Fetch one response. Transport failures and malformed payloads throw for the caller to classify. */
async function requestTemplate(
  request: CliTemplateRequest,
  options: ResolveCliTemplateOptions
): Promise<CliTemplateResponse> {
  const response = await withTimeout(
    options.backend.fetchTemplate(request),
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  );
  if (!isCliTemplateResponse(response)) {
    throw new Error('The backend returned a malformed template response.');
  }
  if (response.status === 'invalid') {
    throw new CliTemplateInvalidError(response.code, response.message);
  }
  return response;
}

function bundledResult(options: ResolveCliTemplateOptions): {
  text: string | null;
  source: CliTemplateSource;
} {
  return { text: options.bundled(), source: 'bundled' };
}

function fallback(
  error: unknown,
  options: ResolveCliTemplateOptions
): { text: string | null; source: CliTemplateSource } {
  if (error instanceof CliTemplateInvalidError) throw error;
  options.onFallback?.(error);
  return bundledResult(options);
}

// fallow-ignore-next-line unused-export
export async function resolveCliTemplate(
  request: CliTemplateRequest,
  options: ResolveCliTemplateOptions
): Promise<{ text: string | null; source: CliTemplateSource }> {
  if (options.source === 'bundled') return bundledResult(options);
  try {
    const response = await requestTemplate(request, options);
    return response.status === 'ok'
      ? { text: response.text, source: 'backend' }
      : { text: null, source: 'backend' };
  } catch (error) {
    return fallback(error, options);
  }
}
