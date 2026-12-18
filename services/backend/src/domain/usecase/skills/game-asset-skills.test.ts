/**
 * Game-asset skill modules.
 *
 * Seam: the exported SKILLS_REGISTRY / SKILL_IDS and each module's
 * SkillModule.getPrompt. These tests catch a missing registration, an ID
 * mismatch, an empty or wrongly headed prompt, and a prompt that drops the
 * command anchors the skill is defined by.
 */

import { describe, expect, it } from 'vitest';

import { SKILL_IDS } from '../../types/skills';
import { gameAsset2dAiSkill } from './modules/game-asset-2d-ai/index';
import { gameAsset3dAiSkill } from './modules/game-asset-3d-ai/index';
import { gameAsset3dProceduralSkill } from './modules/game-asset-3d-procedural/index';
import { SKILLS_REGISTRY } from './registry';

const NEW_SKILLS = [
  { id: 'game-asset-3d-ai', module: gameAsset3dAiSkill },
  { id: 'game-asset-2d-ai', module: gameAsset2dAiSkill },
  { id: 'game-asset-3d-procedural', module: gameAsset3dProceduralSkill },
] as const;

describe('game-asset skills registration', () => {
  it.each(NEW_SKILLS)('exposes $id in SKILL_IDS', ({ id }) => {
    expect(SKILL_IDS).toContain(id);
  });

  it.each(NEW_SKILLS)('registers $id once in SKILLS_REGISTRY', ({ id }) => {
    const matches = SKILLS_REGISTRY.filter((skill) => skill.skillId === id);
    expect(matches).toHaveLength(1);
  });

  it('has no duplicate skill IDs in the registry', () => {
    const ids = SKILLS_REGISTRY.map((skill) => skill.skillId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('uses the registry module for every new ID', () => {
    for (const { id, module } of NEW_SKILLS) {
      expect(SKILLS_REGISTRY.find((skill) => skill.skillId === id)).toBe(module);
    }
  });

  it.each(NEW_SKILLS)('$id description does not name a role', ({ module }) => {
    expect(module.description).not.toContain('game-asset-designer');
  });
});

describe('game-asset skill prompts', () => {
  it.each(NEW_SKILLS)('$id returns a prompt with the activation header', ({ id, module }) => {
    const prompt = module.getPrompt({ cli: 'chatroom' });
    expect(prompt.length).toBeGreaterThan(0);
    expect(prompt.startsWith(`You have been activated with the "${id}" skill.`)).toBe(true);
  });

  it.each(NEW_SKILLS)(
    '$id renders its own rules, evidence labels, and All assets checklist',
    ({ module }) => {
      const prompt = module.getPrompt({ cli: 'chatroom' });
      expect(prompt).toContain('## Game asset rules');
      expect(prompt).toContain('- R1 ');
      expect(prompt).toContain('`measured`, `inspected`, `specified`, `unverified`');
      expect(prompt).toContain(
        'Also apply the All assets checklist with the same evidence labels:'
      );
      expect(prompt).toContain('- Name follows the project convention');
      expect(prompt).toContain('- Style matches the named style reference');
      expect(prompt).toContain(
        "- **Lighting**: renders correctly under the brief's `## Lighting contract`"
      );
      expect(prompt).not.toContain('role prompt');
      expect(prompt).not.toContain('the designer');
      expect(prompt).not.toContain('game-asset-designer');
    }
  );

  it.each(NEW_SKILLS)('$id lets an unverified item be marked not checked', ({ module }) => {
    const prompt = module.getPrompt({ cli: 'chatroom' });
    expect(prompt).toContain('`not checked` with its evidence label');
  });

  it('3D AI prompt anchors the generate-3d command and its dry run', () => {
    const prompt = gameAsset3dAiSkill.getPrompt({ cli: 'chatroom' });
    expect(prompt).toContain('chatroom generate-3d --platform=fal');
    expect(prompt).toContain('--model <Model>');
    expect(prompt).toContain('--dry-run');
    expect(prompt).toContain("--input '<JSON>'");
    expect(prompt).toContain('--confirm-cost');
    expect(prompt).toContain('fal-ai/trellis-2');
    expect(prompt).toContain('metal-whole-texture');
  });

  it('3D AI prompt keeps the lighting contract and its evidence rules', () => {
    const prompt = gameAsset3dAiSkill.getPrompt({ cli: 'chatroom' });
    expect(prompt).toContain('visible, coloured');
    expect(prompt).toContain("preview's Directional and Unlit modes are the game case");
    expect(prompt).toContain('mark that preview inspection `not checked` with the reason');
    expect(prompt).toContain('Studio mode');
    expect(prompt).toContain('never lighting evidence');
    expect(prompt).toContain('Metalness follows the lighting contract');
  });

  it('3D AI prompt keeps the glTF measurement hint', () => {
    const prompt = gameAsset3dAiSkill.getPrompt({ cli: 'chatroom' });
    expect(prompt).toContain(
      'Measure the exported master GLB before recording it: for glTF, `gltf-transform inspect <file>` lists meshes'
    );
  });

  it.each(NEW_SKILLS.map(({ id, module }) => [id, module] as const))(
    'ai and procedural prompts: %s renders the shared All assets checklist',
    (_id, module) => {
      const prompt = module.getPrompt({ cli: 'chatroom' });
      expect(prompt).toContain(
        'Also apply the All assets checklist with the same evidence labels:'
      );
      expect(prompt).toContain('- Name follows the project convention');
      expect(prompt).toContain('- Style matches the named style reference');
      expect(prompt).toContain('- Budgets in the request are met');
    }
  );

  it.each([
    ['3D AI', gameAsset3dAiSkill],
    ['procedural', gameAsset3dProceduralSkill],
  ] as const)('%s prompt renders the lighting definitions it relies on', (_label, module) => {
    const prompt = module.getPrompt({ cli: 'chatroom' });
    expect(prompt).toContain('the existing render of the target rig');
    expect(prompt).toContain("a render of the generated asset loaded in the project's real scene");
    expect(prompt).not.toContain('`not checked` blocks delivery');
  });

  it('2D prompt requires the lighting contract and marks it n/a when not applicable', () => {
    const prompt = gameAsset2dAiSkill.getPrompt({ cli: 'chatroom' });
    expect(prompt).toContain(
      'Do not generate unless `## Output location`, `## Allowed tools`, `## Model`, `## Perspective`, and `## Lighting contract` are present.'
    );
    expect(prompt).toContain(
      'If `## Lighting contract` is `Not applicable.`, mark the lighting item `n/a`.'
    );
  });

  it.each(NEW_SKILLS)('$id prompt has no duplicate section heading', ({ module }) => {
    const prompt = module.getPrompt({ cli: 'chatroom' });
    const headings = [...prompt.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
    expect(new Set(headings).size).toBe(headings.length);
  });

  it('procedural prompt shares the AI 3D PBR checklist', () => {
    const prompt = gameAsset3dProceduralSkill.getPrompt({ cli: 'chatroom' });
    expect(prompt).toContain('Verify the slot for each map');
    expect(prompt).toContain('for example Unreal; confirm for the target engine version');
    expect(prompt).toContain('no baked-in lighting or text in base color');
  });

  it('3D prompts backtick the shared lighting headings', () => {
    for (const module of [gameAsset3dAiSkill, gameAsset3dProceduralSkill]) {
      const prompt = module.getPrompt({ cli: 'chatroom' });
      expect(prompt).toContain("the brief's `## Lighting contract`");
      expect(prompt).toContain('under `## Lighting verification`');
    }
  });

  it.each([
    ['3D AI', gameAsset3dAiSkill],
    ['procedural', gameAsset3dProceduralSkill],
  ] as const)('%s prompt marks the shared lighting item once', (_label, module) => {
    const prompt = module.getPrompt({ cli: 'chatroom' });
    expect(prompt.match(/\*\*Lighting\*\*/g)).toHaveLength(2);
    expect(prompt).toContain('This is the same item as in All assets; mark it once.');
  });

  it('2D AI prompt anchors the generate-image and slice-image commands', () => {
    const prompt = gameAsset2dAiSkill.getPrompt({ cli: 'chatroom' });
    expect(prompt).toContain('chatroom generate-image --platform=fal');
    expect(prompt).toContain('--model <Model>');
    expect(prompt).toContain("--input '<JSON>'");
    expect(prompt).toContain('chatroom slice-image');
    expect(prompt).toContain('remove-image-background --help');
    expect(prompt).toContain('Perspective consistency');
    expect(prompt).toContain('Lighting and palette anchor');
  });

  it('2D AI prompt keeps the trim, naming, and sheet rules', () => {
    const prompt = gameAsset2dAiSkill.getPrompt({ cli: 'chatroom' });
    expect(prompt).toContain('Always pass `--trim` to `chatroom remove-image-background`');
    expect(prompt).toContain('use `--trim-padding` only when the brief names a padding');
    expect(prompt).toContain('Never pass `--names` to `slice-image`');
    expect(prompt).toContain(
      '(sheet: `<Output location>/_work/<sheet>.png`; per-asset and reference edit: the step 4 path)'
    );
    expect(prompt).toContain('ceil(N/(C×R))');
    expect(prompt).toContain(
      "at most the brief's `## Sheet grid` (default 2x2); a larger grid needs a user request quoted in the brief, one asset per cell"
    );
    expect(prompt).toContain('never use a sheet');
    expect(prompt).toContain('A mismatched item is regenerated individually');
    expect(prompt).toContain('as a failed item/open question');
  });

  it('2D AI prompt keeps the perspective and seed wording', () => {
    const prompt = gameAsset2dAiSkill.getPrompt({ cli: 'chatroom' });
    expect(prompt).toContain('A shared seed does not keep perspective across different prompts');
    expect(prompt).toContain("(the brief's `Perspective`, or the one recorded under assumptions)");
  });

  it('procedural prompt anchors the measured inspection and forbids remote generators', () => {
    const prompt = gameAsset3dProceduralSkill.getPrompt({ cli: 'chatroom' });
    expect(prompt).toContain('gltf-transform inspect');
    expect(prompt).not.toContain('measurement command the brief names');
    expect(prompt).not.toContain("the brief's measurement command");
    expect(prompt).toContain('no `chatroom generate-3d`');
    expect(prompt).toContain('No fal call');
    expect(prompt).toContain('Export glTF 2.0/GLB to');
  });

  it('procedural prompt keeps one committed-config policy and its lighting item', () => {
    const prompt = gameAsset3dProceduralSkill.getPrompt({ cli: 'chatroom' });
    expect(prompt).toContain('visible, coloured');
    expect(prompt).toContain('committed only when `## Commit` names it');
    expect(prompt).not.toContain('versioned, committed config');
  });
});
