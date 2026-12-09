/**
 * Command: print the plan template. No auth, no chatroom.
 *
 * The backend renders the latest template; the bundled renderer is the
 * offline fallback.
 */

import { viewPlanTemplate } from '@workspace/backend/prompts/cli/plan/view-template.js';

import type { CliTemplateBackend } from '../../infrastructure/templates/index.js';
import { printResolvedTemplate } from '../print-resolved-template.js';

export interface PlanViewTemplateOptions {
  /** CLI invocation embedded in the template commands (default `chatroom`). */
  cli?: string | undefined;
  /** Test seam; production uses the Convex adapter. */
  backend?: CliTemplateBackend | undefined;
}

export async function printPlanViewTemplate(options: PlanViewTemplateOptions = {}): Promise<void> {
  await printResolvedTemplate({
    request: { id: 'plan.view-template', cli: options.cli },
    bundled: () => viewPlanTemplate({ nativeIntegration: true, cli: options.cli }),
    backend: options.backend,
    missingMessage: 'The backend returned no plan template.',
  });
}
