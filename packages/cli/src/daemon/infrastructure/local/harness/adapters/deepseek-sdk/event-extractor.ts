import type { DirectHarnessSessionEvent } from '../../../../../domain/entities/direct-harness-session.js';
import type { ExtractedChunk } from '../../../../../domain/entities/turn-chunk.js';
import { createStandardSdkChunkExtractor } from '../shared-chunk-extractor.js';

/** DeepSeek emits the standard `message.part.delta` payload shape. */
export function createDeepseekSdkChunkExtractor(): (
  event: DirectHarnessSessionEvent
) => ExtractedChunk | null {
  return createStandardSdkChunkExtractor();
}
