/**
 * Frozen compatibility / cold fallback model list for the codex-sdk harness:
 * `api.harnesses.codexSdk.listModels`.
 *
 * Live Codex availability is discovered by the daemon from its bundled runtime;
 * this endpoint keeps older daemons working and gives a cold start something to
 * show before the first successful discovery.
 */
import { createHarnessListModelsQuery } from './lib';

export const listModels = createHarnessListModelsQuery('codex-sdk');
