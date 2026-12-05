/**
 * Key: `trio:coordinator->architect`.
 * Trio coordinator → architect handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getEntryPointToArchitectHandoffTemplate } from '../../architect-handoff-templates';

export function getCoordinatorArchitectCodeTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToArchitectHandoffTemplate(query, { planPublishing: true });
}
