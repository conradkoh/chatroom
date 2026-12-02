/**
 * Codex SDK model catalog — the machine-local source of `codex-sdk` models.
 *
 * Runs the Codex CLI that `@openai/codex-sdk` itself bundles (`codex debug
 * models`) in its normal mode, which asks Codex to refresh its catalog, and
 * expands the result into Chatroom's canonical model-variant strings. That is
 * what lets a newly released Codex model reach the picker on the next refresh
 * with no Chatroom release.
 *
 * One process read per discovery cycle, no caching: `codex debug models` is an
 * undocumented debug interface, so the compatibility risk is isolated in this
 * one adapter. It carries no credentials and reads no auth files — Codex owns
 * authentication and the daemon inherits the user's local login.
 */

import { execFile as nodeExecFile } from 'node:child_process';

import type { ModelReasoningEffort } from '@openai/codex-sdk';
import {
  CODEX_REASONING_LEVEL_VALUES,
  type CodexReasoningLevel,
} from '@workspace/backend/src/domain/entities/harness/codex-sdk.model-variants.js';
import { prefixCatalogModels } from '@workspace/backend/src/domain/entities/harness/model-provider.js';
import {
  decodeModelVariant,
  encodeModelVariant,
} from '@workspace/backend/src/domain/entities/harness/model-variant.js';

/** Bounds for the external read: enough for a full catalog, never unbounded. */
const CATALOG_EXEC_OPTIONS = {
  encoding: 'utf8',
  timeout: 30_000,
  killSignal: 'SIGKILL',
  maxBuffer: 8 * 1024 * 1024,
  windowsHide: true,
} as const;

type CatalogExecOptions = typeof CATALOG_EXEC_OPTIONS;

/** The failure shape Node hands an `execFile` callback. */
export interface CodexCatalogExecError extends Error {
  code?: string | number | null | undefined;
  killed?: boolean | undefined;
  signal?: string | undefined;
}

/**
 * The external process port. Node's `execFile` satisfies it; tests substitute a
 * callback fake so no test spawns a real Codex binary.
 */
export type CodexCatalogExecFile = (
  file: string,
  args: readonly string[],
  options: CatalogExecOptions,
  callback: (error: CodexCatalogExecError | null, stdout: string, stderr: string) => void
) => void;

/** Production port: Node's asynchronous `execFile`, narrowed to the shape used here. */
export const codexCatalogExecFile: CodexCatalogExecFile = (file, args, options, callback) => {
  nodeExecFile(file, args, options, (error, stdout, stderr) => callback(error, stdout, stderr));
};

/**
 * SDK efforts Chatroom publishes, derived from the shared grammar minus the
 * `none` sentinel (which means "omit the SDK option", not an SDK effort).
 * The `satisfies` check is the compile-time guard that replaced the old cast in
 * the spawn path: if the SDK drops or renames an effort, this stops compiling.
 */
const SDK_REASONING_EFFORTS = CODEX_REASONING_LEVEL_VALUES.filter(
  (level): level is Exclude<CodexReasoningLevel, 'none'> => level !== 'none'
) satisfies readonly ModelReasoningEffort[];

const SDK_REASONING_EFFORT_SET: ReadonlySet<string> = new Set(SDK_REASONING_EFFORTS);

/** One visible catalog model: its slug and the efforts its source advertises. */
interface VisibleCatalogModel {
  slug: string;
  efforts: readonly string[] | undefined;
}

/**
 * Read the machine's Codex model catalog and expand it to canonical
 * `openai/<slug>` variant strings.
 *
 * Rejects — never returns a partial or empty catalog — when the command fails,
 * the output is not a valid catalog, or no model is visible. Callers rely on
 * that: an empty result would look like an authoritative "no models" answer and
 * erase a working list from the picker.
 */
export async function readCodexSdkModelCatalog(
  executablePath: string,
  execFile: CodexCatalogExecFile
): Promise<string[]> {
  const stdout = await runCatalogCommand(executablePath, execFile);
  const entries = parseCatalog(stdout).flatMap(expandVisibleModel);
  if (entries.length === 0) {
    throw new Error('Codex model catalog returned no visible models');
  }
  return prefixCatalogModels('openai', [...new Set(entries)]);
}

/** Run `codex debug models` once, as an argument array — never through a shell. */
function runCatalogCommand(
  executablePath: string,
  execFile: CodexCatalogExecFile
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(executablePath, ['debug', 'models'], CATALOG_EXEC_OPTIONS, (error, stdout) => {
      if (error) {
        reject(new Error(`Codex model catalog command failed: ${describeExecFailure(error)}`));
        return;
      }
      resolve(typeof stdout === 'string' ? stdout : '');
    });
  });
}

/** Short, secret-free description of a process failure — never its output. */
// fallow-ignore-next-line complexity
function describeExecFailure(error: CodexCatalogExecError): string {
  if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    return 'output exceeded the maximum buffer size';
  }
  if (error.killed === true || error.signal !== undefined) {
    return `terminated by ${error.signal ?? 'a signal'}`;
  }
  return error.code !== undefined && error.code !== null
    ? `error code ${String(error.code)}`
    : 'process failed';
}

/** Validate the JSON envelope and keep only list-visible models. */
// fallow-ignore-next-line complexity
function parseCatalog(stdout: string): readonly VisibleCatalogModel[] {
  let payload: unknown;
  try {
    payload = JSON.parse(stdout);
  } catch {
    // Never surface JSON.parse's message: it echoes a slice of the raw output.
    throw new Error('Codex model catalog is invalid: output is not JSON');
  }
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('Codex model catalog is invalid: output is not an object');
  }
  const models = (payload as { models?: unknown }).models;
  if (!Array.isArray(models)) {
    throw new Error('Codex model catalog is invalid: missing models array');
  }
  return models.flatMap((entry, index) => toVisibleModel(entry, index));
}

/**
 * One envelope entry → the visible model it declares.
 *
 * Hidden and unknown visibility values are skipped without touching their
 * metadata; a malformed *visible* entry fails the whole read instead of
 * publishing a partial catalog.
 */
// fallow-ignore-next-line complexity
function toVisibleModel(entry: unknown, index: number): VisibleCatalogModel[] {
  if (typeof entry !== 'object' || entry === null) {
    throw invalidCatalog(index, 'entry is not an object');
  }
  const { slug, visibility, supported_reasoning_levels: levels } = entry as Record<string, unknown>;
  if (visibility !== 'list') return [];
  if (!isPlainModelId(slug)) {
    throw invalidCatalog(index, 'slug is not a plain model id');
  }
  return [{ slug, efforts: parseEfforts(levels, index) }];
}

/** A slug must be a plain id: no whitespace/control chars, no variant brackets. */
// fallow-ignore-next-line complexity
function isPlainModelId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value !== value.trim()) return false;
  if (/[\s\u0000-\u001f\u007f]/.test(value) || value.includes('[') || value.includes(']')) {
    return false;
  }
  try {
    const decoded = decodeModelVariant(value);
    return decoded.model === value && Object.keys(decoded.params).length === 0;
  } catch {
    return false;
  }
}

/** Advertised effort strings, or `undefined` when the model advertises none. */
function parseEfforts(levels: unknown, index: number): readonly string[] | undefined {
  if (levels === undefined) return undefined;
  if (!Array.isArray(levels)) {
    throw invalidCatalog(index, 'supported_reasoning_levels is not an array');
  }
  return levels.map((level) => parseEffort(level, index));
}

/** One advertised effort entry: a bare string or an `{ effort }` object. */
// fallow-ignore-next-line complexity
function parseEffort(level: unknown, index: number): string {
  if (typeof level === 'string' && level.length > 0) return level;
  if (typeof level === 'object' && level !== null) {
    const effort = (level as { effort?: unknown }).effort;
    if (typeof effort === 'string' && effort.length > 0) return effort;
  }
  throw invalidCatalog(index, 'supported_reasoning_levels entry has no effort');
}

/**
 * Plain id, then its `none` compatibility alias, then exactly the efforts this
 * model advertises that Chatroom also understands.
 */
function expandVisibleModel(model: VisibleCatalogModel): string[] {
  const entries = [model.slug, encodeModelVariant(model.slug, { reasoning: 'none' })];
  for (const effort of model.efforts ?? []) {
    if (!SDK_REASONING_EFFORT_SET.has(effort)) continue;
    entries.push(encodeModelVariant(model.slug, { reasoning: effort }));
  }
  return entries;
}

function invalidCatalog(index: number, detail: string): Error {
  return new Error(`Codex model catalog is invalid: model ${index}: ${detail}`);
}
