// fallow-ignore-file unused-class-member
/**
 * DeepseekSdkAgentService — RemoteAgentService for the DeepSeek Harness.
 *
 * Detection reads a PATH `dsh` launcher pinned to `0.3.0-rc.4`. Main-room `spawn()` and
 * `resumeTurn()` are not implemented yet and fail before any child process starts.
 */

import { Effect } from 'effect';

import { BaseCLIAgentService } from '../base-cli-agent-service.js';
import type { DetectionResult } from '../detection-result.js';
import type { SpawnOptions, SpawnResult, VersionInfo } from '../remote-agent-service.js';
import { listDeepseekModelIds } from './deepseek-model-catalog.js';
import {
  DEEPSEEK_COMMAND,
  DEEPSEEK_DISPLAY_NAME,
  DEEPSEEK_HARNESS_ID,
  DEEPSEEK_PINNED_VERSION,
  detectDeepseekInstallation,
} from './deepseek-sdk-package.js';

let wrongVersionWarned = false;

/** Temporary guard until the DeepSeek SDK service implements main-room turns. */
const MAIN_ROOM_NOT_IMPLEMENTED_MESSAGE = 'deepseek-sdk main-room support is not implemented';

export class DeepseekSdkAgentService extends BaseCLIAgentService {
  readonly id = DEEPSEEK_HARNESS_ID;
  readonly displayName = DEEPSEEK_DISPLAY_NAME;
  readonly command = DEEPSEEK_COMMAND;

  async isInstalled(): Promise<boolean> {
    const detection = await detectDeepseekInstallation();
    if (
      detection.result._tag === 'DetectionError' &&
      detection.version !== undefined &&
      !wrongVersionWarned
    ) {
      wrongVersionWarned = true;
      console.warn(`[deepseek-sdk] ${detection.result.reason}`);
    }
    return detection.result._tag === 'Installed';
  }

  override detectInstallationEffect(): Effect.Effect<DetectionResult, never> {
    return Effect.promise(async () => (await detectDeepseekInstallation()).result);
  }

  async getVersion(): Promise<VersionInfo | null> {
    const detection = await detectDeepseekInstallation();
    if (detection.result._tag !== 'Installed') return null;
    return { version: DEEPSEEK_PINNED_VERSION, major: 0 };
  }

  async listModels(): Promise<string[]> {
    try {
      return listDeepseekModelIds();
    } catch (err) {
      console.warn('[deepseek-sdk] listModels failed:', err instanceof Error ? err.message : err);
      return [];
    }
  }

  /** Main-room start fails before any child process starts until the service is implemented. */
  async spawn(_options: SpawnOptions): Promise<SpawnResult> {
    throw new Error(MAIN_ROOM_NOT_IMPLEMENTED_MESSAGE);
  }

  /** Main-room turn resume fails before any process work until the service is implemented. */
  async resumeTurn(_pid: number, _prompt: string): Promise<void> {
    throw new Error(MAIN_ROOM_NOT_IMPLEMENTED_MESSAGE);
  }
}
