/**
 * Key: `trio:verifier->coordinator`.
 * Trio verifier → coordinator handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getVerifierToEntryPointHandoffTemplate } from '../../verifier-handoff-templates';

export function getVerifierCoordinatorCodeTemplate(query: HandoffTemplateQuery): string {
  return getVerifierToEntryPointHandoffTemplate(query);
}
