/**
 * Trio v2 handoff template catalog — role-owned contracts.
 */
// fallow-ignore-file unused-export unused-type
import { trioV2ArchitectHandoffContract } from './architect';
import { trioV2CoordinatorHandoffContract } from './coordinator';
import { trioV2GameAssetDesignerHandoffContract } from './game-asset-designer';
import { trioV2PrimeHandoffContract } from './prime';
import { trioV2ProductManagerHandoffContract } from './product-manager';
import { trioV2PromptEngineerHandoffContract } from './prompt-engineer';
import { trioV2RefineHandoffContract } from './refine';
import { trioV2ResearcherHandoffContract } from './researcher';
import { trioV2ReviewerHandoffContract } from './reviewer';
import { trioV2TriageHandoffContract } from './triage';
import { trioV2UiuxEngineerHandoffContract } from './uiux-engineer';
import { trioV2VerifierHandoffContract } from './verifier';
import {
  validateBuiltinTeamRoleHandoffContracts,
  type BuiltinTeamHandoffCatalog,
  type RoleHandoffContract,
} from '../../../cli/handoff-templates/contracts';

export const TRIO_V2_ROLE_HANDOFF_CATALOG = {
  coordinator: trioV2CoordinatorHandoffContract,
  prime: trioV2PrimeHandoffContract,
  refine: trioV2RefineHandoffContract,
  architect: trioV2ArchitectHandoffContract,
  'prompt-engineer': trioV2PromptEngineerHandoffContract,
  'product-manager': trioV2ProductManagerHandoffContract,
  researcher: trioV2ResearcherHandoffContract,
  reviewer: trioV2ReviewerHandoffContract,
  'uiux-engineer': trioV2UiuxEngineerHandoffContract,
  'game-asset-designer': trioV2GameAssetDesignerHandoffContract,
  triage: trioV2TriageHandoffContract,
  verifier: trioV2VerifierHandoffContract,
} satisfies BuiltinTeamHandoffCatalog<'trio-v2'>;

export const TRIO_V2_ROLE_HANDOFF_CONTRACTS: readonly RoleHandoffContract[] = Object.values(
  TRIO_V2_ROLE_HANDOFF_CATALOG
);

export const validatedTrioV2RoleHandoffContracts: readonly RoleHandoffContract[] = (() => {
  validateBuiltinTeamRoleHandoffContracts('trio-v2', TRIO_V2_ROLE_HANDOFF_CONTRACTS);
  return TRIO_V2_ROLE_HANDOFF_CONTRACTS;
})();

export function listTrioV2RoleHandoffContracts(): readonly RoleHandoffContract[] {
  return validatedTrioV2RoleHandoffContracts;
}
