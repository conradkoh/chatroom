import fs from 'node:fs';
import path from 'node:path';

import {
  TEAM_PRESET_IDS,
  TEAM_PRESETS,
  type TeamPresetId,
} from '@workspace/shared/domain/team-presets';
import { describe, expect, test } from 'vitest';

import { renderHandoffTemplate } from '../cli/handoff-templates';
import { getPlannerGuidance } from './duo/prompts/planner';
import { getSoloGuidance } from './solo/prompts/solo';
import { getCoordinatorGuidance } from './trio/prompts/coordinator';
import { getSpecifierGuidance } from './trio/prompts/specifier';
import { getProductManagerGuidance } from '../cli/roles/product-manager';
import { buildSelectorContext, getRoleGuidanceFromContext } from '../selector-context';
import {
  type CharacterisationTeam,
  renderInitSystemPrompt,
  renderRolePrompt,
} from './role-prompt-characterisation';

/** The approved rule text, pinned as a known-good literal so a helper edit cannot silently change it. */
const ANSWER_FIRST_RULE =
  "- **Answer first, then work:** when the user's message asks a question, seeks information, or asks for clarification, answer it in a handoff to `user` and ask them to confirm nothing is left unclear. Start the work that message implies — delegating, briefing, or editing — after the answer has settled it. When the answer is all the message asked for, the answer is the deliverable and no work starts.";

/** Start of the shared architecture gate line, pinned so its one rendering site cannot drift. */
const ARCHITECTURE_GATE_PREFIX = '- **Architect before backend design changes:**';

/** The approved reviewer-pass gate, pinned so its one rendering site cannot drift. */
const REVIEWER_PASS_GATE =
  '- **Reviewer pass on demand:** when task delivery includes a `<reviewer-gate>` block, follow it before handing off to `user`. The `reviewer` handoff template defines the review and verification requests.';

/** The approved branch gate, pinned so its one rendering site cannot drift. */
const BRANCH_GATE =
  '- **Branch before a state change:** a request that changes a file in this repository or system state needs a new branch. Create and check out the new branch before any delegation or edit. A branch operation changes no repository file. System state is a deployment, a database, or a remote service. Chatroom records such as a backlog item or a document are not file or system state. A request that changes no file and no system state starts no new branch.';

/** Rendered guidance for a preset team's declared entry point. */
function renderPresetEntryPoint(teamId: TeamPresetId): string {
  return getRoleGuidanceFromContext(
    buildSelectorContext({
      role: TEAM_PRESETS[teamId].entryPoint,
      teamRoles: [...TEAM_PRESETS[teamId].roles],
      teamName: TEAM_PRESETS[teamId].name,
      teamId,
      convexUrl: 'http://127.0.0.1:3210',
      chatroomId: 'test-chatroom-id',
      nativeIntegration: false,
    })
  );
}

const BASE = {
  convexUrl: 'http://127.0.0.1:3210',
  chatroomId: 'test-chatroom-id',
  nativeIntegration: false,
  isEntryPoint: true,
};

/** Rendered entry-point guidance per team, keyed by team name so a reorder cannot swap teams. */
const ENTRY_POINTS = {
  trio: [
    'trio coordinator',
    'coordinator',
    '`specifier`',
    getCoordinatorGuidance({
      ...BASE,
      role: 'coordinator',
      teamRoles: [...TEAM_PRESETS.trio.roles],
    }),
  ],
  duo: [
    'duo planner',
    'planner',
    '`builder`',
    getPlannerGuidance({
      ...BASE,
      role: 'planner',
      teamRoles: ['planner', 'builder', 'uiux-engineer', 'product-manager'],
    }),
  ],
  solo: [
    'solo solo',
    'solo',
    'you',
    getSoloGuidance({
      ...BASE,
      role: 'solo',
      teamRoles: ['solo', 'uiux-engineer', 'product-manager'],
    }),
  ],
} as const;

/** Every entry-point fixture, in report order. Individual tests select by the named keys above. */
const ENTRY_POINT_FIXTURES = [ENTRY_POINTS.trio, ENTRY_POINTS.duo, ENTRY_POINTS.solo] as const;

describe.each(ENTRY_POINT_FIXTURES)(
  '%s routing rules',
  (_name, entryPoint, implementer, guidance) => {
    test('names the division of labour and the entry point', () => {
      expect(guidance).toContain(
        `**Routing rules (\`${entryPoint}\`), apply the first that matches:**`
      );
      expect(guidance).toContain('`product-manager` answers *what* and *whether*');
      expect(guidance).toContain('never designs layout');
      expect(guidance).toContain('`uiux-engineer` answers *how it looks and behaves*');
      expect(guidance).toContain('never decides scope');
    });

    test('states the seven rules in order', () => {
      const markers = [
        '1. **Bug report:** goes to `triage` first.',
        '2. **Feature or existing-UI change with undecided or ambiguous scope:** goes to `product-manager` first',
        '3. **Work that involves a UI design decision, with agreed scope:**',
        '4. **Non-game icons, illustrations, and asset files:**',
        '5. **Backend contract, API, or schema change:** goes to `architect` first.',
        '6. **Agent-facing prompt text that needs a design decision:** ',
        '7. **Existing UI work with no UI design decision:** Send the work straight to',
      ];
      let previous = -1;
      for (const marker of markers) {
        const index = guidance.indexOf(marker);
        expect(index, marker).toBeGreaterThan(previous);
        previous = index;
      }
    });

    test('bug reports go to triage first and skip product-manager and uiux-engineer', () => {
      expect(guidance).toContain(
        'Neither `product-manager` nor `uiux-engineer` is involved unless the fix itself needs a scope or design decision.'
      );
    });

    test('work involving a UI design decision needs a uiux-engineer design before UI work', () => {
      expect(guidance).toContain(
        'Treat work as UI design work when you must choose how an interface looks or behaves.'
      );
      expect(guidance).toContain(
        'a new or reworked screen, panel, flow, interaction, or visible state'
      );
      expect(guidance).toContain(
        'layout, component structure, responsive behaviour, or keyboard behaviour'
      );
      expect(guidance).toContain(
        implementer === 'you'
          ? 'Send the work to `uiux-engineer` for a design before any UI work by you.'
          : `Send the work to \`uiux-engineer\` for a design before any ${implementer} UI work.`
      );
      expect(guidance).toContain('Do not start UI implementation without that design');
      expect(guidance).toContain('Exclude a request that only creates or changes asset files.');
      expect(guidance).toContain(
        'Exclude work that follows an existing design or pattern and needs no new choice.'
      );
    });

    test('puts bug triage, product-manager scope, and uiux design ahead of implementation', () => {
      const entryPointIndex = guidance.indexOf(
        `**Routing rules (\`${entryPoint}\`), apply the first that matches:**`
      );
      const triageIndex = guidance.indexOf('1. **Bug report:** goes to `triage` first.');
      const productManagerIndex = guidance.indexOf(
        '2. **Feature or existing-UI change with undecided or ambiguous scope:** goes to `product-manager` first'
      );
      const uiuxIndex = guidance.indexOf(
        'Send the work to `uiux-engineer` for a design before any'
      );
      const implementationIndex = guidance.indexOf(
        'Do not start UI implementation without that design'
      );
      const residualIndex = guidance.indexOf('7. **Existing UI work with no UI design decision:**');
      for (const index of [
        entryPointIndex,
        triageIndex,
        productManagerIndex,
        uiuxIndex,
        implementationIndex,
        residualIndex,
      ]) {
        expect(index).toBeGreaterThan(-1);
      }
      expect(entryPointIndex).toBeLessThan(triageIndex);
      expect(triageIndex).toBeLessThan(productManagerIndex);
      expect(productManagerIndex).toBeLessThan(uiuxIndex);
      expect(uiuxIndex).toBeLessThan(implementationIndex);
      expect(implementationIndex).toBeLessThan(residualIndex);
    });

    test('existing UI work with no UI design decision skips uiux-engineer', () => {
      expect(guidance).toContain(
        `Send the work straight to ${implementer}, with no \`uiux-engineer\`.`
      );
      expect(guidance).toContain(
        'Apply this rule only when the work follows an existing design or pattern exactly.'
      );
      expect(guidance).toContain(
        'Examples include user-supplied wording, a specified value or token change, and wiring to an existing component.'
      );
      expect(guidance).toContain(
        'Examples also include a refactor or test change with no visible change.'
      );
    });

    test('does not contain the superseded UI routing titles or gate label', () => {
      expect(guidance).not.toContain('New feature with a UI surface and agreed scope');
      expect(guidance).not.toContain('Existing UI with no new surface and no design decision');
      expect(guidance).not.toContain('(the new-UI-feature routing rule)');
    });

    test('asset files are never routed to product-manager or uiux-engineer', () => {
      expect(guidance).toMatch(
        /\*\*Non-game icons, illustrations, and asset files:\*\*[^\n]*`product-manager`[^\n]*`uiux-engineer`/
      );
    });

    test('applies the product-manager UI and UX review section', () => {
      expect(guidance).toContain(
        'follow its `## UI and UX review` section (the UI design routing rule)'
      );
    });

    test('refers to routing rules by topic, never by number', () => {
      expect(guidance).not.toMatch(/\brules? (?:\d+|one|two|three|four|five|six)\b|#\d/i);
    });

    test('answers a question and settles it before any work starts', () => {
      const rule = ANSWER_FIRST_RULE;
      expect(guidance).toContain(rule);
      expect(guidance.indexOf(rule)).toBe(guidance.lastIndexOf(rule));
      expect(guidance).toContain(`${rule}\n- **Routing rules (`);
    });

    test('renders the reviewer-pass gate exactly once, after every other gate', () => {
      expect(guidance.split(REVIEWER_PASS_GATE)).toHaveLength(2);
      expect(guidance.split('**Reviewer pass on demand:**')).toHaveLength(2);
      expect(guidance.indexOf(REVIEWER_PASS_GATE)).toBeGreaterThan(
        guidance.indexOf('**Product manager before scoping')
      );
    });

    test('renders the architecture gate once, as a whole line, before the reviewer-pass gate', () => {
      const gateLines = guidance
        .split('\n')
        .filter((line) => line.startsWith(ARCHITECTURE_GATE_PREFIX));
      expect(gateLines).toHaveLength(1);
      expect(guidance.indexOf(gateLines[0] ?? '')).toBeLessThan(
        guidance.indexOf(REVIEWER_PASS_GATE)
      );
    });

    test('keeps bug-first routing ahead of the backend-contract marker and the architecture gate', () => {
      const bugFirst = guidance.indexOf('1. **Bug report:** goes to `triage` first.');
      const backendContract = guidance.indexOf(
        '5. **Backend contract, API, or schema change:** goes to `architect` first.'
      );
      const architectureGate = guidance.indexOf(ARCHITECTURE_GATE_PREFIX);
      expect(bugFirst).toBeGreaterThan(-1);
      expect(backendContract).toBeGreaterThan(bugFirst);
      expect(architectureGate).toBeGreaterThan(backendContract);
    });
  }
);

describe('every preset entry point renders the architecture gate once', () => {
  test.each([...TEAM_PRESET_IDS])('%s', (teamId) => {
    const guidance = renderPresetEntryPoint(teamId);
    const gateLines = guidance
      .split('\n')
      .filter((line) => line.startsWith(ARCHITECTURE_GATE_PREFIX));

    expect(gateLines).toHaveLength(1);
    expect(guidance.indexOf(gateLines[0] ?? '')).toBeLessThan(guidance.indexOf(REVIEWER_PASS_GATE));
    expect(gateLines[0]).toContain(
      'read the cited design, resolve its scope/risk trade-off and confirm a runnable primary proof'
    );
  });
});

/** Reference to the architecture gate, as the slicing sentence names it. */
const ARCHITECTURE_GATE_REFERENCE = /\bclear the architecture gate\b/i;

/** Acceptance text the rendered gate line must carry, so a bare heading cannot satisfy the guard. */
const ARCHITECTURE_GATE_ACCEPTANCE =
  'Before starting or delegating implementation, read the cited design, resolve its scope/risk trade-off and confirm a runnable primary proof.';

/** True when the prompt refers to the architecture gate without a rendered gate line that defines it. */
function hasUnresolvedArchitectureGate(prompt: string): boolean {
  return (
    ARCHITECTURE_GATE_REFERENCE.test(prompt) &&
    !prompt
      .split('\n')
      .some(
        (line) =>
          line.startsWith(ARCHITECTURE_GATE_PREFIX) && line.includes(ARCHITECTURE_GATE_ACCEPTANCE)
      )
  );
}

/** Planner fixtures: preset planners, and custom identities whose membership decides the gate. */
const PLANNER_GATE_ROWS: readonly {
  label: string;
  team: CharacterisationTeam;
  expectsGate: boolean;
}[] = [
  {
    label: 'Duo preset planner',
    team: {
      teamId: 'duo',
      teamName: TEAM_PRESETS.duo.name,
      teamRoles: [...TEAM_PRESETS.duo.roles],
    },
    expectsGate: true,
  },
  {
    label: 'Trio preset planner',
    team: {
      teamId: 'trio',
      teamName: TEAM_PRESETS.trio.name,
      teamRoles: [...TEAM_PRESETS.trio.roles],
    },
    expectsGate: true,
  },
  {
    label: 'Solo preset planner',
    team: {
      teamId: 'solo',
      teamName: TEAM_PRESETS.solo.name,
      teamRoles: [...TEAM_PRESETS.solo.roles],
    },
    expectsGate: false,
  },
  {
    label: 'custom planner with architect and builder',
    team: {
      teamId: 'characterisation-custom-team',
      teamName: 'Custom Team',
      teamRoles: ['tester', 'architect', 'builder', 'specifier'],
    },
    expectsGate: true,
  },
  {
    label: 'custom planner with builder and no architect',
    team: {
      teamId: 'characterisation-custom-team',
      teamName: 'Custom Team',
      teamRoles: ['tester', 'builder', 'specifier'],
    },
    expectsGate: false,
  },
  {
    label: 'custom planner with architect and no builder',
    team: {
      teamId: 'characterisation-custom-team',
      teamName: 'Custom Team',
      teamRoles: ['tester', 'architect', 'specifier'],
    },
    expectsGate: false,
  },
];

describe.each(PLANNER_GATE_ROWS)(
  '$label renders the architecture gate pair',
  ({ team, expectsGate }) => {
    test.each([
      ['per-message prompt', () => renderRolePrompt(team, 'planner')],
      ['CLI init prompt', () => renderInitSystemPrompt(team, 'planner')],
      ['native init prompt', () => renderInitSystemPrompt(team, 'planner', 'claude-sdk')],
    ])('%s', (_surface, render) => {
      const prompt = render();

      expect(hasUnresolvedArchitectureGate(prompt)).toBe(false);
      expect(ARCHITECTURE_GATE_REFERENCE.test(prompt)).toBe(expectsGate);
      const gateLines = prompt
        .split('\n')
        .filter((line) => line.startsWith(ARCHITECTURE_GATE_PREFIX));
      expect(gateLines).toHaveLength(expectsGate ? 1 : 0);
      if (expectsGate) {
        // Removing the gate line must leave the reference unresolved: the guard reads the real definition.
        const withoutGate = prompt
          .split('\n')
          .filter((line) => !line.startsWith(ARCHITECTURE_GATE_PREFIX))
          .join('\n');
        expect(hasUnresolvedArchitectureGate(withoutGate)).toBe(true);
      }
    });
  }
);

describe('every preset entry point renders the answer-first gate', () => {
  test.each([...TEAM_PRESET_IDS])('%s', (teamId) => {
    const guidance = renderPresetEntryPoint(teamId);
    const rule = ANSWER_FIRST_RULE;

    expect(guidance).toContain(rule);
    expect(guidance.indexOf(rule)).toBe(guidance.lastIndexOf(rule));
    expect(guidance).toContain(`${rule}\n- **Routing rules (`);
  });
});

describe('every preset entry point renders the reviewer-pass gate once', () => {
  test.each([...TEAM_PRESET_IDS])('%s', (teamId) => {
    const guidance = renderPresetEntryPoint(teamId);
    expect(guidance.split(REVIEWER_PASS_GATE)).toHaveLength(2);
    expect(guidance.split('**Reviewer pass on demand:**')).toHaveLength(2);
    expect(guidance.indexOf(REVIEWER_PASS_GATE)).toBeGreaterThan(
      guidance.indexOf('**Product manager before scoping')
    );
    expect(guidance.split('follow it before handing off to `user`')).toHaveLength(2);
    const delegates = guidance.includes('**Show the user an existing file:**');
    if (delegates) {
      expect(guidance.indexOf(REVIEWER_PASS_GATE)).toBeGreaterThan(
        guidance.indexOf('**Show the user an existing file:**')
      );
    } else {
      expect(guidance.split('**Implementation Guidelines:**')[1] ?? '').not.toContain(
        '**Reviewer pass on demand:**'
      );
    }
  });
});

describe('the reviewer-pass gate renders after the delegating gates', () => {
  test.each([ENTRY_POINTS.trio, ENTRY_POINTS.duo])('%s', (_name, _entry, _impl, guidance) => {
    expect(guidance.indexOf(REVIEWER_PASS_GATE)).toBeGreaterThan(
      guidance.indexOf('**Show the user an existing file:**')
    );
  });
});

test('keeps the answer-first rule in its shared authoring module', () => {
  const label = ANSWER_FIRST_RULE.match(/\*\*(.+?):\*\*/)![1];
  const content = fs.readFileSync(
    path.resolve(__dirname, 'entry-point-coordination-gates.ts'),
    'utf8'
  );
  expect(content).toContain(`**${label}:**`);
});

const PROMPTS_ROOT = path.resolve(__dirname, '..');
const SHARED_ENTRY_POINT_MODULE = 'teams/entry-point-coordination-gates.ts';

/** Production .ts sources under services/backend/prompts. */
function productionSources(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) productionSources(absolute, out);
    else if (entry.name.endsWith('.ts') && !/\.(?:test|spec|typecheck)\.ts$/.test(entry.name)) {
      out.push(absolute);
    }
  }
  return out;
}

/** Production prompt sources that contain the text, relative to services/backend/prompts. */
function promptSourcesContaining(text: string): string[] {
  return productionSources(PROMPTS_ROOT)
    .filter((file) => fs.readFileSync(file, 'utf8').includes(text))
    .map((file) => path.relative(PROMPTS_ROOT, file).split(path.sep).join('/'));
}

describe('the answer-first rule is authored once', () => {
  test('only the shared entry-point module states the rule', () => {
    expect(promptSourcesContaining('**Answer first, then work:**')).toEqual([
      SHARED_ENTRY_POINT_MODULE,
    ]);
  });
});

describe('the branch gate is authored once', () => {
  test('only the shared entry-point module states the rule', () => {
    expect(promptSourcesContaining('**Branch before a state change:**')).toEqual([
      SHARED_ENTRY_POINT_MODULE,
    ]);
  });
});

describe.each(ENTRY_POINT_FIXTURES)(
  '%s decision routing',
  (_name, entryPoint, _implementer, guidance) => {
    test('routes every behaviour question to the role that owns it', () => {
      expect(guidance).toContain(`**Decision routing (\`${entryPoint}\`):**`);
      expect(guidance).toContain('every behaviour question');
      expect(guidance).toContain('Route *what* and *whether* to `product-manager`');
      expect(guidance).toContain('Route *how* and contracts to `architect`');
      expect(guidance).toContain('Route *how it looks and behaves* to `uiux-engineer`');
      expect(guidance).toContain('Route agent-facing prompt text to `prompt-engineer`');
    });

    test('scopes routing to delegated development work and leaves conversation with the entry point', () => {
      expect(guidance).toContain(
        'govern delegated development work: a request to change code, behavior, or docs in this repository'
      );
      expect(guidance).toContain(
        'Conversation is yours: answer questions, explanations, opinions, brainstorming, status, the wording of your own reply, and non-development topics yourself, without routing them to a specialist'
      );
      expect(guidance).toContain('ask one focused question in chat, not a list');
      expect(guidance).toContain(
        'Conversation that is not delegated development work is not routed under this rule.'
      );
    });

    test('has no "never" in the decision-routing rule and no absolute ban on conversation or product-defaults routing', () => {
      expect(guidance).not.toContain('never hand `user` a list of decisions');
      const routingStart = guidance.indexOf('**Decision routing (');
      const routingEnd = guidance.indexOf('**Product manager before scoping');
      expect(routingStart).toBeGreaterThan(-1);
      expect(routingEnd).toBeGreaterThan(routingStart);
      const rule = guidance.slice(routingStart, routingEnd);
      expect(rule).not.toMatch(/\bnever\b/i);
      expect(rule).not.toContain('product defaults');
    });

    test('product-manager gate triggers on a request to build, not on feature talk', () => {
      expect(guidance).toContain(
        "when the user asks for a new feature to be built in this repository. When the feature's scope is ambiguous or undecided"
      );
      expect(guidance).toContain(
        'A question, an opinion, or brainstorming about a possible feature is conversation: answer it yourself, without a specialist handoff.'
      );
      expect(guidance).not.toContain('without a handoff.');
    });

    test('reaches user only for a decision the user owns', () => {
      expect(guidance).toContain(
        'Beyond the reply the answer-first rule requires, reach `user` only for a decision the user owns'
      );
      expect(guidance).not.toContain('Reach `user` only for a decision the user owns');
      expect(guidance).toContain(
        'an irreversible or destructive action: deletion, data loss, an irreversible migration, an externally visible or production-affecting action, or spending money'
      );
    });

    test('a what/whether question reaches user only when the team has no product-manager', () => {
      expect(guidance).toContain(
        'a *what*/`whether` question when your team composition has no `product-manager`'
      );
    });

    test('cites the owner answer by document or message id', () => {
      expect(guidance).toContain("Cite the owner's answer by its document or message id");
    });

    test('appears after the routing rules and replaces the old user question line', () => {
      expect(guidance.indexOf('**Decision routing (')).toBeGreaterThan(
        guidance.indexOf('**Routing rules (')
      );
      expect(guidance).not.toContain('put any open question that blocks planning to `user`');
      expect(guidance).toContain(
        'Settle any open question it raises under the decision-routing rule'
      );
    });
  }
);

describe.each(ENTRY_POINT_FIXTURES)(
  '%s prompt-engineer routing',
  (_name, _entry, _impl, guidance) => {
    test('routes agent-facing prompt text through the prompt engineer', () => {
      expect(guidance).toContain('goes to `prompt-engineer` for a prompt-change brief');
      expect(guidance).toContain('The architect routing rule applies first');
    });
  }
);

describe('prompt engineer routing is team-correct', () => {
  const trio = ENTRY_POINTS.trio[3];
  const duo = ENTRY_POINTS.duo[3];
  const solo = ENTRY_POINTS.solo[3];

  test('trio and duo pass the proposed text to the implementation role', () => {
    expect(trio).toContain('before any `specifier` delegation; pass its proposed text verbatim');
    expect(duo).toContain('before any `builder` delegation; pass its proposed text verbatim');
  });

  test('solo applies the proposed text itself', () => {
    expect(solo).toContain('before you edit it; apply its proposed text verbatim');
    expect(solo).toContain('goes straight to you');
  });

  test('duo and trio product-manager gate names the prompt engineer', () => {
    expect(duo).toContain('any researcher, architect, prompt-engineer, or');
    expect(trio).toContain('any researcher, architect, prompt-engineer, or');
  });
});

describe('asset rule routes to each team implementation role; solo handles assets itself', () => {
  test.each([
    ['duo', ENTRY_POINTS.duo[3], '`builder`'],
    ['trio', ENTRY_POINTS.trio[3], '`specifier`'],
    ['trio-v2', renderPresetEntryPoint('trio-v2'), '`prime`'],
  ] as const)('%s routes asset work to %s', (_teamId, guidance, implementationRole) => {
    expect(guidance).toContain(
      `go to ${implementationRole} with the matching game-asset skill, not to \`product-manager\` and not to \`uiux-engineer\``
    );
  });

  test('solo handles the asset work itself and names no role', () => {
    expect(ENTRY_POINTS.solo[3]).toContain(
      'you handle the asset work yourself with the matching game-asset skill; never send it to `product-manager` or `uiux-engineer`'
    );
    expect(ENTRY_POINTS.solo[3]).not.toContain('this team has no');
  });
});

describe('product manager UI and UX review reminder', () => {
  test('prompt tells the product manager to remind the entry point', () => {
    const guidance = getProductManagerGuidance({
      nativeIntegration: false,
      recipientRole: 'coordinator',
      cli: 'chatroom',
    });
    expect(guidance).toContain('`## UI and UX review` section');
    expect(guidance).toContain(
      'remind `coordinator` that it must get a `uiux-engineer` design before any UI work on this new feature'
    );
    expect(guidance).toContain('Never design layout yourself');
  });
});

describe('trio v2 coordinator routes UI design work to uiux-engineer before prime', () => {
  const guidance = renderPresetEntryPoint('trio-v2');

  test('sends design-decision work to uiux-engineer before any prime UI work', () => {
    expect(guidance).toContain(
      'Send the work to `uiux-engineer` for a design before any `prime` UI work.'
    );
    expect(guidance).toContain(
      "Do not start UI implementation without that design, and cite the design's message id when you delegate."
    );
    expect(guidance).toContain('Exclude a request that only creates or changes asset files.');
  });

  test('sends existing UI work with no design decision straight to prime', () => {
    expect(guidance).toContain('Send the work straight to `prime`, with no `uiux-engineer`.');
    expect(guidance).not.toContain('New feature with a UI surface and agreed scope');
    expect(guidance).not.toContain('Existing UI with no new surface and no design decision');
  });
});

describe('trio v2 entry point names prime in the asset gate', () => {
  const guidance = renderPresetEntryPoint('trio-v2');

  test('hands asset work to prime and keeps uiux-engineer out of asset files', () => {
    expect(guidance).toContain('hand off to `prime` and name the matching game-asset skill');
    expect(guidance).toContain(
      'Do not assign asset generation, or those asset-integration edits, to `uiux-engineer`'
    );
    expect(guidance).toContain('The `prime` role owns application logic outside those paths');
    expect(guidance).not.toContain('`builder`');
  });

  test('duo and trio hand asset work to their implementation role and keep builder as the logic owner', () => {
    expect(renderPresetEntryPoint('duo')).toContain(
      'hand off to `builder` and name the matching game-asset skill'
    );
    const trio = renderPresetEntryPoint('trio');
    expect(trio).toContain('hand off to `specifier` and name the matching game-asset skill');
    expect(trio).toContain('The builder generates the asset files itself');
  });
});

describe('specifier UI rule', () => {
  const guidance = getSpecifierGuidance({
    ...BASE,
    role: 'specifier',
    teamRoles: [...TEAM_PRESETS.trio.roles],
  });

  test('requires a cited ux-design document and reports the gap to coordinator', () => {
    expect(guidance).toContain(
      '**No UI implementation of a new UI feature without a named design.**'
    );
    expect(guidance).toContain('cites a `ux-design` document under `## Documents`');
    expect(guidance).toContain('Report the gap to `coordinator`');
  });

  test('does not tell the specifier to contact uiux-engineer or product-manager', () => {
    expect(guidance).not.toContain('hand off to `uiux-engineer`');
    expect(guidance).not.toContain('hand off to `product-manager`');
    expect(guidance).toContain('do not try to contact a specialist');
  });
});

/** The team identity a role prompt renders for, as the characterisation helper receives it. */
function teamFixture(teamId: TeamPresetId): CharacterisationTeam {
  return {
    teamId,
    teamName: TEAM_PRESETS[teamId].name,
    teamRoles: [...TEAM_PRESETS[teamId].roles],
  };
}

describe('every preset entry point renders the branch gate once', () => {
  test.each([...TEAM_PRESET_IDS])('%s', (teamId) => {
    const guidance = renderPresetEntryPoint(teamId);

    expect(guidance.split(BRANCH_GATE)).toHaveLength(2);
    expect(guidance.split('**Branch before a state change:**')).toHaveLength(2);
    expect(guidance.split('Create and check out the new branch')).toHaveLength(2);
    expect(guidance.indexOf(BRANCH_GATE)).toBeLessThan(guidance.indexOf(ARCHITECTURE_GATE_PREFIX));
    expect(guidance.indexOf(BRANCH_GATE)).toBeLessThan(guidance.indexOf(REVIEWER_PASS_GATE));
  });

  test('states the branch trigger, the exclusion, and the class-rule compatibility', () => {
    const guidance = renderPresetEntryPoint('trio');

    expect(guidance).toContain(
      'Create and check out the new branch before any delegation or edit.'
    );
    expect(guidance).toContain('A branch operation changes no repository file.');
    expect(guidance).toContain(
      'A request that changes no file and no system state starts no new branch.'
    );
  });
});

describe('the branch gate precedes the delegating gates', () => {
  test.each(['duo', 'trio', 'trio-v2'] as const)('%s', (teamId) => {
    const guidance = renderPresetEntryPoint(teamId);

    for (const gate of [
      '- **Ground new work first:**',
      ARCHITECTURE_GATE_PREFIX,
      '- **All asset generation goes to the implementation role:**',
      '- **Bug reports go to triage first:**',
      '- **Show the user an existing file:**',
    ]) {
      expect(guidance, gate).toContain(gate);
      expect(guidance.indexOf(BRANCH_GATE), `${teamId} branch gate before ${gate}`).toBeLessThan(
        guidance.indexOf(gate)
      );
    }
  });
});

/** Entry point and the role that pushes the branch it creates, per preset team. */
const BRANCH_OWNERSHIP_ROWS: readonly {
  teamId: TeamPresetId;
  entryPoint: string;
  implementationRole: string;
  pushRule: string;
}[] = [
  {
    teamId: 'duo',
    entryPoint: 'planner',
    implementationRole: 'builder',
    pushRule: 'commit, push the branch, leave the working tree clean',
  },
  {
    teamId: 'solo',
    entryPoint: 'solo',
    implementationRole: 'solo',
    pushRule: 'Commit work with descriptive, atomic commit messages',
  },
  {
    teamId: 'trio',
    entryPoint: 'coordinator',
    implementationRole: 'builder',
    pushRule: 'commit, push the branch, leave the working tree clean',
  },
  {
    teamId: 'trio-v2',
    entryPoint: 'coordinator',
    implementationRole: 'prime',
    pushRule: 'Commit and push the branch. Leave the working tree clean.',
  },
];

describe('entry point creates the branch before the implementation role pushes it', () => {
  test.each(BRANCH_OWNERSHIP_ROWS)(
    '$teamId: $entryPoint → $implementationRole',
    ({ teamId, entryPoint, implementationRole, pushRule }) => {
      const pair = `${teamId}: ${entryPoint} → ${implementationRole}`;
      const team = teamFixture(teamId);
      const entryPointPrompt = renderRolePrompt(team, entryPoint);
      const implementationPrompt = renderRolePrompt(team, implementationRole);

      expect(entryPointPrompt.split(BRANCH_GATE), pair).toHaveLength(2);
      expect(implementationPrompt, `${pair} pushes the branch it receives`).toContain(pushRule);
      if (entryPoint !== implementationRole) {
        expect(implementationPrompt, `${pair} creates no branch of its own`).not.toContain(
          'Create and check out the new branch'
        );
      }
    }
  );
});

describe('trio-v2 small edits keep the branch gate', () => {
  test('names the branch gate as still applying and keeps it in the prompt', () => {
    const prompt = renderRolePrompt(teamFixture('trio-v2'), 'coordinator');

    expect(prompt).toContain('The branch gate still applies.');
    expect(prompt.split(BRANCH_GATE)).toHaveLength(2);
  });
});

describe('non-preset rosters resolve the branch gate by role signature', () => {
  const CUSTOM_CONTEXT = {
    convexUrl: 'http://127.0.0.1:3210',
    chatroomId: 'test-chatroom-id',
    nativeIntegration: false,
  };

  test('a roster whose roles resolve to a preset renders the gate once', () => {
    const guidance = getRoleGuidanceFromContext(
      buildSelectorContext({
        ...CUSTOM_CONTEXT,
        role: 'coordinator',
        teamId: 'custom-team',
        teamName: 'Custom Team',
        teamRoles: ['coordinator', 'prime', 'refine'],
      })
    );

    expect(guidance.split(BRANCH_GATE)).toHaveLength(2);
  });

  test('the frozen custom roster renders no branch gate on its entry-point roles', () => {
    const team = {
      teamId: 'custom-team',
      teamName: 'Custom Team',
      teamRoles: ['tester', 'architect', 'builder', 'specifier'],
    };

    for (const role of ['planner', 'coordinator']) {
      const guidance = getRoleGuidanceFromContext(
        buildSelectorContext({ ...CUSTOM_CONTEXT, ...team, role })
      );
      expect(guidance, role).not.toContain(BRANCH_GATE);
    }
  });
});

describe('delegation templates name the branch the entry point created', () => {
  const DELIVERY_EXPECTATIONS_FIELD =
    '## Delivery expectations\n<the new branch you created; commit, push, and PR expectations from the user; or `None stated.`>';

  test.each([
    ['trio', 'coordinator', 'specifier'],
    ['trio-v2', 'coordinator', 'prime'],
  ] as const)('%s %s → %s', (teamId, fromRole, toRole) => {
    const template = renderHandoffTemplate(
      { teamId, fromRole, toRole },
      { chatroomId: 'test-chatroom-id' }
    );

    expect(template).toContain(DELIVERY_EXPECTATIONS_FIELD);
  });
});
