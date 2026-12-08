// fallow-ignore-file unused-file
import type { TeamPresetId } from '@workspace/shared/domain/team-presets';

import { DUO_PROMPT_MODULE } from './duo/prompts/module';
import { TEAM_PROMPT_MODULES, type TeamPromptModule } from './registry';
import { SOLO_PROMPT_MODULE } from './solo/prompts/module';
import { TRIO_PROMPT_MODULE } from './trio/prompts/module';
import { TRIO_V2_PROMPT_MODULE } from './trio-v2/prompts/module';

// The real registry satisfies the exhaustive contract.
const registry: { readonly [T in TeamPresetId]: TeamPromptModule<T> } = TEAM_PROMPT_MODULES;
void registry;

// Each real module satisfies its own preset contract.
const duoModule: TeamPromptModule<'duo'> = DUO_PROMPT_MODULE;
void [duoModule, SOLO_PROMPT_MODULE, TRIO_PROMPT_MODULE, TRIO_V2_PROMPT_MODULE];

// @ts-expect-error a team module without role identity is rejected
const missingIdentity: TeamPromptModule<'duo'> = {
  teamId: 'duo',
  getRoleGuidance: () => null,
  getTeamContext: () => '',
};
void missingIdentity;

// @ts-expect-error a team module without role guidance dispatch is rejected
const missingRoleGuidance: TeamPromptModule<'duo'> = {
  teamId: 'duo',
  roleIdentity: DUO_PROMPT_MODULE.roleIdentity,
  getTeamContext: () => '',
};
void missingRoleGuidance;

// @ts-expect-error a team module without team context is rejected
const missingTeamContext: TeamPromptModule<'duo'> = {
  teamId: 'duo',
  roleIdentity: DUO_PROMPT_MODULE.roleIdentity,
  getRoleGuidance: () => null,
};
void missingTeamContext;

// A module cannot fill another preset's key in the dispatch table.
const wrongPresetKey = {
  ...TEAM_PROMPT_MODULES,
  // @ts-expect-error the duo module cannot fill the solo preset key
  solo: DUO_PROMPT_MODULE,
} satisfies { [T in TeamPresetId]: TeamPromptModule<T> };
void wrongPresetKey;
