/**
 * Resolve the `chatroom get-next-task` reminder and guidance at runtime.
 *
 * Two ids, two texts, one port. The fetch runs in parallel and both results
 * share one fallback warning. A template failure never fails the command: the
 * reminder and guidance are advisory, so each text falls back to the bundled
 * renderer on its own.
 */

import { getNextTaskGuidance, getNextTaskReminder } from '@workspace/backend/prompts/cli/index.js';
import type { CliTemplateId } from '@workspace/backend/prompts/cli/templates/contract.js';

import {
  getCliTemplateSource,
  resolveCliTemplate,
  warnBundledTemplateFallback,
  type CliTemplateBackend,
} from '../../infrastructure/templates/index.js';

/** The only two ids this command reads. */
type GetNextTaskTemplateId = Extract<CliTemplateId, `get-next-task.${string}`>;

export interface GetNextTaskCopy {
  guidance: string;
  reminder: string;
}

/** Resolve one text; any failure returns its bundled copy and reports once. */
async function resolveOne(
  id: GetNextTaskTemplateId,
  bundled: () => string,
  backend: CliTemplateBackend,
  onFallback: (reason: unknown) => void
): Promise<string> {
  try {
    const { text } = await resolveCliTemplate(
      { id },
      {
        backend,
        bundled,
        source: getCliTemplateSource(),
        onFallback,
      }
    );
    if (text !== null) return text;
    onFallback(new Error(`The backend returned no ${id} text.`));
  } catch (error) {
    // A backend refusal is not a user error here: the command must keep waiting.
    onFallback(error);
  }
  return bundled();
}

/** Fetch both texts in parallel and share one fallback warning. */
export async function resolveGetNextTaskCopy(
  backend: CliTemplateBackend
): Promise<GetNextTaskCopy> {
  let warned = false;
  const onFallback = (reason: unknown): void => {
    if (warned) return;
    warned = true;
    warnBundledTemplateFallback(reason);
  };

  const [guidance, reminder] = await Promise.all([
    resolveOne('get-next-task.guidance', getNextTaskGuidance, backend, onFallback),
    resolveOne('get-next-task.reminder', getNextTaskReminder, backend, onFallback),
  ]);

  return { guidance, reminder };
}
