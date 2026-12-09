/**
 * Command: print the handoff template for one sender → recipient pair.
 *
 * The command is unauthenticated and calls the backend when it can. The
 * bundled renderer is the offline fallback. Pair resolution and the exact
 * error messages live in the backend pair resolver; this wrapper only handles
 * CLI output and exit status.
 */

import { viewHandoffTemplate } from '@workspace/backend/prompts/cli/handoff/view-template.js';
import type { HandoffTemplatePairInput } from '@workspace/backend/prompts/cli/handoff-templates/pair.js';

import type { CliTemplateBackend } from '../../infrastructure/templates/index.js';
import { printResolvedTemplate } from '../print-resolved-template.js';

export interface HandoffViewTemplateOptions extends HandoffTemplatePairInput {
  /** CLI invocation embedded in the template commands (default `chatroom`). */
  cli?: string | undefined;
  /** Test seam; production uses the Convex adapter. */
  backend?: CliTemplateBackend | undefined;
}

export async function printHandoffViewTemplate(options: HandoffViewTemplateOptions): Promise<void> {
  const { backend, cli, ...pair } = options;
  await printResolvedTemplate({
    request: { id: 'handoff.view-template', ...pair, cli },
    bundled: () => viewHandoffTemplate({ ...pair, cli, nativeIntegration: true }),
    backend,
    missingMessage: 'The backend returned no handoff template.',
  });
}
