/**
 * Key: `trio:builder->specifier`.
 * Builder → specifier work-complete/blocked handback. Body only: the pair resolver
 * prepends the recipient callout and the title line.
 */

import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getBuilderHandbackTemplate } from '../../builder-handback-handoff-templates';

/** Getter for the trio `builder` → `specifier` handoff. */
export function getBuilderSpecifierCodeTemplate(query: HandoffTemplateQuery): string {
  return getBuilderHandbackTemplate(query);
}
