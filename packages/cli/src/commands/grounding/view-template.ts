/**
 * Command: print the grounding template. No auth, no chatroom.
 *
 * The backend renders the latest template; the bundled renderer is the
 * offline fallback.
 */

import { viewGroundingTemplate } from '@workspace/backend/prompts/cli/grounding/view-template.js';

import type { CliTemplateBackend } from '../../infrastructure/templates/index.js';
import { printResolvedTemplate } from '../print-resolved-template.js';

export interface GroundingViewTemplateOptions {
  /** Test seam; production uses the Convex adapter. */
  backend?: CliTemplateBackend | undefined;
}

export async function printGroundingViewTemplate(
  options: GroundingViewTemplateOptions = {}
): Promise<void> {
  await printResolvedTemplate({
    request: { id: 'grounding.view-template' },
    bundled: () => viewGroundingTemplate(),
    backend: options.backend,
    missingMessage: 'The backend returned no grounding template.',
  });
}
