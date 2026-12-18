/**
 * Shared, domain-neutral rules for the `game-asset-2d-ai`, `game-asset-3d-ai`,
 * and `game-asset-3d-procedural` skills.
 *
 * Lives outside `modules/`, which holds one `<skill-id>/index.ts` per registry
 * skill (see `../registry.ts`). This file is a helper shared by three skills,
 * not a skill itself.
 *
 * The three skill prompts render this same generic block so the brief, the
 * checks, and the delivery report cannot drift apart. Domain-specific rules
 * (generator commands, flags, package contents, sheet and tile steps, and the
 * 3D/2D checklists) live in the matching skill.
 */

import {
  GAME_ASSET_EVIDENCE_DEFINITIONS,
  GAME_ASSET_EVIDENCE_LABEL_LIST,
  GAME_ASSET_NEVER_CLAIM_RULE,
  GAME_ASSET_RESULT_RULE,
} from './game-asset-evidence';

const GAME_ASSET_RULES: readonly string[] = [
  'Write only under `Output location` and `Allowed edit paths`; never overwrite or delete unless the brief names the path.',
  'Mark `pass` or `fail` only with `measured` or `inspected` evidence (labels below).',
  'If the generator is missing, `FAL_API_KEY` is not set, or generation fails, stop generation, deliver `spec only`, quote the exact error in Summary, and list it under Open questions. Do not retry in a loop.',
  'Do not install or run any remote tool, script, or skill, and do not fetch generator code.',
  'Never switch generators.',
  'Describe generated output as production-ready only when every checklist item for it passes with `measured` or `inspected` evidence.',
  'Commit only when the brief names the paths and the commit message.',
  'Generate only when the brief names an output location and allowed tools.',
  "You own the lighting and palette anchor for the asset set: from the brief's `## Lighting contract` and `## Style reference`, define one shared anchor (palette, light direction, colour temperature, background, material treatment) and repeat it word for word in every prompt of the set. Write every prompt yourself; the brief states goals and constraints, not prompts.",
  'Honour the `## Lighting contract`: no lighting may be baked into the base colour. If the generator\'s whole-surface metal warning (named in `game-asset-3d-ai`) remains after one regeneration, or any other material warning remains, report it under Open questions. The **rig reference render** is "the existing render of the target rig, attached by path under `## Lighting contract`, used as a style target before generation. It is input only and cannot support `pass`."',
  "Verify lighting under the target conditions, not the generator's. A `pass` also needs an **asset-in-rig render**: \"a render of the generated asset loaded in the project's real scene after generation, attached by path under `## Lighting verification`. Only this render supports `pass`.\" Producing it is never your job. Without it the lighting checklist item is `not checked`, which blocks delivery (the Summary starts `Delivered, lighting not verified:`). The lighting item is `n/a` when the brief's `## Lighting contract` is `Not applicable.`",
];

/** `- R1 <rule>` lines used inside a skill prompt's rules block. */
function formatGameAssetRules(): string {
  return GAME_ASSET_RULES.map((rule, index) => `- R${index + 1} ${rule}`).join('\n');
}

/**
 * The complete `## Game asset rules` section every game-asset skill prompt
 * renders: the numbered rules, the four evidence labels, and the claim rules.
 * Three skills read it, so it renders from here and nowhere else.
 */
export function formatGameAssetRulesSection(): string {
  return `## Game asset rules

${formatGameAssetRules()}

Say exactly how each claim was established, using only these evidence labels (${GAME_ASSET_EVIDENCE_LABEL_LIST}):

${GAME_ASSET_EVIDENCE_DEFINITIONS}

${GAME_ASSET_NEVER_CLAIM_RULE} ${GAME_ASSET_RESULT_RULE}`;
}
