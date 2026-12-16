import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { dirname } from 'node:path';

import { maskApiKey, storedConfigSchema } from './schema.js';
import type { StoredConfig, StoredConnection } from './schema.js';
import type { ConnectionView } from '../types.js';

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

function emptyStoredConfig(): StoredConfig {
  return { version: 1, connections: [], precedence: {} };
}

function cloneConfig(config: StoredConfig): StoredConfig {
  return structuredClone(config);
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

function describeFsError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function summarizeIssues(error: { issues: { path: PropertyKey[]; message: string }[] }): string {
  return error.issues
    .slice(0, 3)
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.map(String).join('.') : 'config';
      return `${path}: ${issue.message}`;
    })
    .join('; ');
}

/** Remove a connection and clear its ID from every precedence list. */
export function removeConnectionFromDraft(draft: StoredConfig, connectionId: string): boolean {
  const index = draft.connections.findIndex((connection) => connection.id === connectionId);
  if (index === -1) return false;
  draft.connections.splice(index, 1);
  for (const model of Object.keys(draft.precedence)) {
    const ids = draft.precedence[model];
    if (!ids) continue;
    draft.precedence[model] = ids.filter((id) => id !== connectionId);
  }
  return true;
}

export interface MoveConnectionToBottomResult {
  inList: boolean;
  changed: boolean;
}

/**
 * Move a connection to the end of one model's stored precedence list.
 * Never adds absent connections and never touches other model lists.
 */
export function moveConnectionToBottomInDraft(
  draft: StoredConfig,
  model: string,
  connectionId: string
): MoveConnectionToBottomResult {
  const ids = draft.precedence[model];
  if (!ids || !ids.includes(connectionId)) return { inList: false, changed: false };
  if (ids[ids.length - 1] === connectionId) return { inList: true, changed: false };
  draft.precedence[model] = [...ids.filter((id) => id !== connectionId), connectionId];
  return { inList: true, changed: true };
}

/**
 * Owns the persisted gateway config file. One promise queue serializes mutations so
 * concurrent socket calls cannot interleave read-modify-write cycles.
 */
export class AIGatewayConfigStore {
  private current: StoredConfig = emptyStoredConfig();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly path: string) {}

  async load(): Promise<void> {
    let raw: string;
    try {
      raw = await fs.readFile(this.path, 'utf8');
    } catch (error) {
      if (isEnoent(error)) {
        this.current = emptyStoredConfig();
        return;
      }
      throw new Error(`AI Gateway config could not be read: ${describeFsError(error)}`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('AI Gateway config file could not be parsed');
    }

    const result = storedConfigSchema.safeParse(parsed);
    if (!result.success) {
      throw new Error(`AI Gateway config file is invalid: ${summarizeIssues(result.error)}`);
    }
    this.current = result.data;
  }

  getSnapshot(): StoredConfig {
    return cloneConfig(this.current);
  }

  async mutate(fn: (draft: StoredConfig) => void): Promise<StoredConfig> {
    const operation = this.queue.then(async () => {
      const draft = cloneConfig(this.current);
      fn(draft);
      const validated = storedConfigSchema.parse(draft);
      await this.write(validated);
      this.current = validated;
      return cloneConfig(validated);
    });
    this.queue = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  }

  toConnectionView(connection: StoredConnection): ConnectionView {
    return {
      id: connection.id,
      label: connection.label,
      maskedKey: maskApiKey(connection.apiKey),
      enabled: connection.enabled,
      createdAt: connection.createdAt,
      updatedAt: connection.updatedAt,
    };
  }

  private async write(config: StoredConfig): Promise<void> {
    const dir = dirname(this.path);
    await fs.mkdir(dir, { recursive: true, mode: DIR_MODE });
    await fs.chmod(dir, DIR_MODE);
    const temp = `${this.path}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
    try {
      await fs.writeFile(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: FILE_MODE });
      await fs.rename(temp, this.path);
      // writeFile's mode only applies on create; tighten an existing file too.
      await fs.chmod(this.path, FILE_MODE);
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}
