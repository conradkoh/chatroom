# Prompts

Agent prompt generation system.

## Folder Structure

```
prompts/
├── types/              # Shared types (selector context, prompt sections, CLI types)
├── sections/           # Shared prompt sections
├── cli/                # CLI command generators, sections, role guidance, and handoffs
├── base/               # Base prompts (shared by all teams)
├── policies/           # Platform policy text (security, design, performance)
├── review-guidelines/  # Shared review policy text
├── native/             # Native harness prompt assembly
├── attachments/        # Attachment guidance and delivery attachment rendering
├── agentic-query/      # Agentic query system prompt and result validation
├── config/             # Configuration-driven prompt text (agent general knowledge)
├── config.ts           # Prompt configuration constants and shell snippets
├── utils/              # Shared prompt utilities
├── task-delivery/      # Task delivery assembly and handoff target output
├── teams/              # Team-owned prompts, handoff contracts, and the dispatch registry
│   ├── registry.ts     # The only team dispatch table
│   ├── legacy-team-composition.ts
│   ├── duo/
│   ├── solo/
│   ├── trio/
│   ├── trio-v2/
│   └── custom/
└── generator.ts        # Prompt composers
```

## Prompt text ownership

Every prompt file in the families below belongs to one of three text classes.

| Class                       | Definition                                                                             | Files                                                                                                                                                                                                                                                                                                  |
| --------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Independent text            | Same bytes for every team, role, and harness. Names no builtin role or preset.         | `sections/writing-standard.ts`, `sections/session-vs-chatroom-task.ts`, `policies/*`, `base/shared/token-activity-note.ts`                                                                                                                                                                             |
| Shared contextual rendering | One renderer outside the team folders that produces different bytes from caller input. | `sections/*` except the two independent files, `cli/sections/*`, `cli/roles/*`, `cli/handoff/*`, `cli/handoff-templates/*`, `base/shared/getting-started-content.ts`, `base/webapp/*`, `native/*`, `utils/*`, `task-delivery/*`, `attachments/*`, `config/*`, `review-guidelines/*`, `agentic-query/*` |
| Team-owned text             | Fixed prose that one preset team owns. Reached only through `teams/registry.ts`.       | `teams/<preset>/prompts/*`, `teams/<preset>/handoff-templates/*`                                                                                                                                                                                                                                       |

The prompt files directly under `teams/` belong to no preset team. They are parameterised shared rendering, not team-owned text.

- `*-handoff-templates.ts` — the shared specialist handoff bodies. Each renders from the handoff query or its caller's options. `reviewer-verification.ts` also holds the verdict vocabulary.
- `entry-point-coordination-gates.ts` — the entry-point gates, rendered from the `entryPointRole` and `implementationRole` a preset passes.

Game-asset skill text shared by the three game-asset skills lives outside this folder in `services/backend/src/domain/usecase/skills/shared/`. That folder holds the game-asset rules, the evidence labels, and the All assets checklist that each skill prompt renders.

- `plan-authoring-guidance.ts` — the optional plan request and plan-authoring text, rendered from its options.
- `registry.ts` — the only team dispatch table. It holds `TeamPromptModule<T>` and `TEAM_PROMPT_MODULES`.
- `index.ts` — the team-config barrel.
- `legacy-team-composition.ts` — the roster-derived compatibility renderer. The Legacy scope below covers it.
- `test-agent-enumeration.ts`, `role-prompt-characterisation.ts`, and `cross-role-script-audit.ts` — test-only rosters, characterisation renders, and audits. They add no prompt text.

Each preset team declares its own module object in `teams/<preset>/prompts/module.ts`. The object satisfies `TeamPromptModule<T>` from `teams/registry.ts`. It supplies `teamId`, `roleIdentity`, `getRoleGuidance`, and `getTeamContext`. `TEAM_PROMPT_MODULES` is the only dispatch table. `teams/team-prompt-module.typecheck.ts` proves the compiler rejects a missing member or a wrong preset key.

## Invariant sections

The independent text below must stay byte-identical for every preset team and every authored role.

- `sections/writing-standard.ts` — `WRITING_STANDARD`.
- `sections/session-vs-chatroom-task.ts` — `getSessionVsChatroomTaskSection()`.
- `policies/design.ts`, `policies/security.ts`, `policies/performance.ts`.
- `base/shared/token-activity-note.ts` — `getTokenActivityInProgressNote()` and `getNativeTokenActivityInProgressNote()`.
- `generator.ts` — `generateGeneralInstructions()`.

`team-agent-agnostic-prompts.test.ts` proves the property. It renders every preset and role pair through the real composers. It fails when one row drifts, or when a builtin role, preset key, or preset display name enters an independent section. `teams/test-agent-enumeration.ts` supplies the roster matrix.

## Role-aware scope

These files render bytes that change with the caller, so they are not independent text.

- `sections/role-identity.ts`, `sections/team-context.ts`, `sections/role-guidance.ts`, `sections/getting-started.ts`, `sections/classification-guide.ts`, `sections/handoff-options.ts`, `sections/next-step.ts`, `sections/commands-reference.ts`, `sections/glossary.ts`, `sections/activated-skills.ts`.
- `cli/sections/*` — shared entry-point mechanics that read the role, the team, and the command surface.
- `cli/roles/*` — role guidance and handoff bodies for builtin roles. The base table renders for every role a preset module does not handle, including specialists inside a preset team. It is also the fallback for rooms outside a preset team.
- `native/*`, `task-delivery/*`, `attachments/*`, `review-guidelines/*`, and `base/shared/getting-started-content.ts`.

`selector-context.ts` builds the context. `generator.ts` composes the result.

## Runtime template reads

`services/backend/convex/prompts/templates.ts` serves the CLI templates at runtime. It calls the existing pure renderers in `cli/handoff/`, `cli/handoff-templates/`, `cli/document/`, `cli/plan/`, `cli/grounding/`, `cli/init/`, and `cli/get-next-task/`. The `cli/init/` renderer is also the `chatroom init` bundled fallback. It adds no template text and no second registry. The published CLI keeps a bundled copy as the offline fallback.

## Legacy scope

These files keep a compatibility path for rooms outside the preset teams.

- `teams/custom/prompts/role-identity.ts` — frozen identity catalogue for unknown teams and for roles outside a preset's membership.
- `role-identity-fallback.ts` — custom `tester`, ephemeral, retired, and generic identities.
- `teams/legacy-team-composition.ts` — roster-derived composition for Duo, Solo, and the legacy planner. It still labels a Solo roster that names specialists as a Duo team. The correction is deferred.
- `cli/roles/planner.ts` — the legacy delegating and self-implementing planner guidance. It reaches the four team-owned workflow leaves and the composition helper only through `teams/registry.ts`.
- `cli/roles/fromContext.ts` — the solo base-guidance mapping for those rooms.

## Command Generators

Each CLI command has a `command.ts` file that generates command strings. This ensures:

- **Single source of truth** for command format
- **Type safety** via discriminated unions
- **No drift** between prompts and actual CLI

### Available Commands

| Command         | Generator                      | Description                             |
| --------------- | ------------------------------ | --------------------------------------- |
| `handoff`       | `cli/handoff/command.ts`       | Complete task and hand off to next role |
| `notify-user`   | `cli/notify-user/command.ts`   | Post an interim update to the user      |
| `get-next-task` | `cli/get-next-task/command.ts` | Wait for incoming tasks                 |

### Usage

```typescript
import { handoffCommand } from './cli/handoff/command.js';
import { getNextTaskCommand } from './cli/get-next-task/command.js';
import { getCliInvocation } from './cli/command-surface.js';

// Resolve the invocation once per render:
//   `chatroom`, plus the local Convex env prefix when the render names one.
const cli = getCliInvocation(undefined); // 'chatroom'

// Examples with placeholders (for documentation)
handoffCommand({ cli });
// → "chatroom handoff --chatroom-id=\"<chatroom-id>\" --role=\"<role>\" --next-role=\"<target>\" << 'CHATROOM_HANDOFF_END' ..."

getNextTaskCommand({ cli });
// → "chatroom get-next-task --chatroom-id=\"<chatroom-id>\" --role=\"<role>\""

// Commands with real values (for actual prompts)
handoffCommand({
  chatroomId: 'abc123',
  role: 'builder',
  nextRole: 'planner',
  cli,
});
// → "chatroom handoff --chatroom-id=\"abc123\" --role=\"builder\" --next-role=\"planner\" << 'CHATROOM_HANDOFF_END' ..."
```

## Guidelines

1. **All CLI commands in prompts must use command generators** - Never hardcode command strings. Build every command with `cliCommand(cli, group, rest)` so one invocation token serves every render
2. **Colocate command.ts with its command folder** - `cli/<command-name>/command.ts`
3. **Types go in prompts/types/** - Shared across all command generators
4. **Use command generators for actual prompts** - Uses real values from context
