/**
 * Command: show the descriptor, send command, reply pair, and rendered
 * template for one sender → recipient pair.
 *
 * No authentication and no chatroom id. The backend renders the latest
 * template; the bundled renderer is the offline fallback.
 */

import { listHandoffTemplatesCommand } from '@workspace/backend/prompts/cli/handoff-templates/list-templates.js';
import type { HandoffTemplatePairInput } from '@workspace/backend/prompts/cli/handoff-templates/pair.js';

import type { CliTemplateBackend } from '../../infrastructure/templates/index.js';
import { printResolvedTemplate } from '../print-resolved-template.js';

export interface ListTemplatesOptions extends HandoffTemplatePairInput {
  /** CLI invocation embedded in the template commands (default `chatroom`). */
  cli?: string | undefined;
  /** Test seam; production uses the Convex adapter. */
  backend?: CliTemplateBackend | undefined;
}

export async function printHandoffListTemplates(options: ListTemplatesOptions): Promise<void> {
  const { backend, cli, ...pair } = options;
  await printResolvedTemplate({
    request: { id: 'handoff.list-templates', ...pair, cli },
    bundled: () => listHandoffTemplatesCommand({ ...pair, cli }),
    backend,
    missingMessage: 'The backend returned no handoff template.',
  });
}
