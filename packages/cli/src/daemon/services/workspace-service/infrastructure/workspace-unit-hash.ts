import { createHash } from 'node:crypto';

import type { WorkspaceStateUnit } from '../../../domain/entities/workspace-state-unit.js';
import { canonicalWorkspaceUnitText } from '../../../domain/usecase/workspace-state-unit.js';

/** SHA-1 hex digest of a unit's canonical text. Equal digests mean the unit has not changed. */
export function hashWorkspaceUnit(unit: WorkspaceStateUnit): string {
  return createHash('sha1').update(canonicalWorkspaceUnitText(unit)).digest('hex');
}
