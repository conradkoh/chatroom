/**
 * Key: `duo:planner->verifier`.
 * Duo planner → verifier handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getEntryPointToVerifierHandoffTemplate } from '../../verifier-handoff-templates';

export function getPlannerVerifierCodeTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToVerifierHandoffTemplate(query);
}
