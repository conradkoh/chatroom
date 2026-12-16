---
type: best-practice
title: Agent role classes
description: One authored permission class per builtin agent role. The policy table is the only source of the file-edit rule, and the audit keeps this document equal to the code.
tags: [agents, roles, classes, permissions, testing]
status: stable
---

# Agent role classes

Every builtin agent role declares exactly one **class**. The class is a _permission ceiling_: it is
the most a role may do, and a role's own guidance may be stricter. Only `work` may edit repository
files; `coordination`, `exploration`, `planning` and `review` may not.

The class is authored once — `roleClass` on the shared metadata in
`packages/shared/src/domain/agent-role.ts` — and its policy lives in
`packages/shared/src/domain/agent-role-class.ts`. The backend prompts, the webapp sidebar and future
tooling all derive from those two files. There is no second table, no schema field, no API payload
field and no runtime gate: the constraint is audited, not enforced at write time.

## The five classes

<!-- role-classes:start -->

| class          | roles                                                                                         | file edits  | document kinds                             |
| -------------- | --------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------ |
| `coordination` | `specifier`, `planner`                                                                        | `forbidden` | `note`                                     |
| `planning`     | `architect`, `product-manager`, `uiux-engineer`                                               | `forbidden` | `prd`, `design`, `ux-design`, `note`       |
| `exploration`  | `researcher`, `triage`                                                                        | `forbidden` | `research`, `note`                         |
| `review`       | `reviewer`                                                                                    | `forbidden` | `review`, `coding-standards-audit`, `note` |
| `work`         | `builder`, `coordinator`, `game-asset-designer`, `prime`, `prompt-engineer`, `refine`, `solo` | `allowed`   | `design`, `note`                           |

<!-- role-classes:end -->

The table is machine-read: `services/backend/prompts/agent-role-classes.test.ts` parses it between
the two comments. It fails when the table differs from the code. The differences covered are a role
added, removed or reclassified, a changed `file edits` value, or a changed document-kind list. Editing the table without editing the
code fails, and so does the reverse.

`unclassified` is not a class. It is the state of a custom, retired (`enhancer`), unknown or
otherwise non-builtin role. No class rule is rendered for it, no class constraint applies, and it
sorts after every class wherever roles are ordered by class.

## Hard constraints

| Id  | Constraint                                                                                                                                                                                                                                                                                                            | Proof                                                                                                           |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| C1  | Every builtin role declares exactly one class; a role without one does not compile; an unknown class throws at module load.                                                                                                                                                                                           | `packages/shared/src/domain/agent-role.test.ts`, `packages/shared/src/domain/agent-team-contracts.typecheck.ts` |
| C2  | Only `work` permits file edits; the other four classes forbid them.                                                                                                                                                                                                                                                   | `packages/shared/src/domain/agent-role.test.ts`, `services/backend/prompts/agent-role-classes.test.ts`          |
| C3  | Every rendered builtin role prompt carries its own class sentence exactly once and no other class's; an unclassified role carries none.                                                                                                                                                                               | `services/backend/prompts/agent-role-classes.test.ts` (real `renderInitSystemPrompt` renders, CLI and native)   |
| C4  | Every document kind's authors have a class whose policy lists that kind.                                                                                                                                                                                                                                              | `services/backend/prompts/agent-role-classes.test.ts`                                                           |
| C5  | This document's table equals the code table.                                                                                                                                                                                                                                                                          | `services/backend/prompts/agent-role-classes.test.ts`                                                           |
| C6  | The plan author (`PLAN_AUTHOR_ROLE`) is a `planning` role.                                                                                                                                                                                                                                                            | `services/backend/prompts/agent-role-classes.test.ts`                                                           |
| C7  | Every class rule that a role's own guidance limits carries its tiebreaker in the rendered sentence. The class's `fileEditCeilingNote` (`work`) and the role's `fileEditException` (`triage`) render after `fileEditRule`, inside the same `**Role class constraint:**` line. No narrowed role relies on source order. | `services/backend/prompts/cli/roles/role-edit-stance.test.ts`, `packages/shared/src/domain/agent-role.test.ts`  |
| C8  | The agent sidebar renders the permanent roles as one team-ordered list. It places every ephemeral role behind exactly one disclosure that shows or hides all of them. The class appears only as a per-row marker, never as a section or a list partition.                                                             | `apps/webapp/src/modules/chatroom/components/AgentPanel/AgentPanel.test.tsx`                                    |

Not machine-checked, review by reading: that no non-`work` role's guidance grants an edit beyond the
class sentence, and that a `work` role actually edits. Scanning prose for edit verbs was rejected: it
false-positives on prohibitions and gives false confidence.

## The work-role ceiling

`fileEdits: 'allowed'` is a ceiling, not an instruction. A `work` role may edit repository files, and
may be given narrower guidance by its own role file. Every `work` prompt therefore renders the ceiling note
`Your own role guidance may be stricter; where it is, follow it.` (the class policy's
`fileEditCeilingNote`). That note comes immediately after the class rule. The rendered class sentence therefore states
the permission and its tiebreaker in one line. The last line an agent reads resolves the tension
rather than repeating the contradiction. `prompt-engineer` is one recorded narrowing: it is `work`
by classification and its guidance is advisory. Its prompt keeps "do not edit files, run builds,
tests, or snapshot updates, publish plans". The ceiling note settles it in favour of that stance.
Do not reclassify it to make the guidance and the class look aligned, and do not widen its guidance to
match the class. `coordinator` is the other narrowing: it is `work` and handles administrative tasks
and small edits itself. Its guidance sends changes outside that boundary to `prime` and
existing-change rework to `refine`. The ceiling note settles those limits in favour of the
coordinator's guidance. `game-asset-designer` keeps a scope limit on _what_ it edits, not an edit
prohibition, so it needs no narrowing; the same note covers it.

Class and document kind are separate axes. `DOCUMENT_AUTHORS` in
`services/backend/src/domain/entities/document.ts` remains the authority for who publishes which kind.
The class policy lists the kinds a class _may_ publish, and C4 proves every actual author is inside
its class ceiling. `prompt-engineer` (`work`, publishes `design`) is why the two tables are not a
bijection. The audit is listed for `review` because `reviewer` publishes it. `reviewer` is the
only role in the class, and it publishes `review` and `coding-standards-audit`.

## The builder CI rule

The builder does not wait on GitHub checks and does not monitor CI/CD. Neither is part of the pass
unless the user explicitly asked to work on a task that requires it. The builder finishes at its local
gates (the brief's `## Verification flags`), commits, pushes and hands off.

## Compatibility

Unclassified roles — custom roles, `tester`, the retired `enhancer`, and any legacy persisted role —
have no class. No class rule is rendered into their prompts, no class constraint applies to them, and
they group under `unclassified`. The audit covers builtin roles only.

## How to audit a change

- **New builtin role:** declare `roleClass` in the shared metadata (the compiler requires it), add the
  role to this document's table, and run the class audit.
- **Reclassified role:** edit the shared metadata, this table, and re-run the audit; check the role's
  rendered prompt in the characterisation snapshots.
- **A prompt whose own guidance contradicts its class rule is a finding.** This covers a grant for a
  non-`work` role, or a prohibition for a `work` role. Narrow or widen the prose deliberately, and declare
  the difference in data so the rendered class sentence resolves it. Put `fileEditException` on the role for
  a grant beyond the class, or a class `fileEditCeilingNote` for a ceiling inside it. An agent must
  never be left with a body statement and a class rule that disagree and no tiebreaker.
- **A new document kind or author:** check the author's class policy lists the kind (C4).
- **A UI change:** group and order with `sortAgentRolesByClass`; never hand-roll a second class
  order. In the agent sidebar the class is a per-row marker (one glyph, `aria-hidden`, named in the
  row's accessible label). It is never a section header and never a per-row text tag. The permanent roles
  render as one team-ordered list. Every ephemeral role sits behind a single `Ephemeral (n)`
  disclosure that shows or hides all of them.

### The one accepted exception: `triage`

`services/backend/prompts/cli/roles/triage.ts` lets a `triage` run write one file — step 3's "A
focused regression test may be written as evidence. Do not edit implementation files." That grant
applies while `triage` is class `exploration`. That class's rule forbids editing repository files. The grant is an
accepted, reasoned exception, not an oversight:

- The exception is rendered with the rule it limits, not left to source order. `triage`'s class
  sentence reads `Role class: exploration. Editing repository files is forbidden for this role class.
Exception: the single regression test your own guidance permits as evidence.` The exception is
  declared as `fileEditException` on the `triage` entry of
  `packages/shared/src/domain/agent-role.ts`, so it reaches the agent in the same line as the
  prohibition. It is deliberately per-role: `researcher` shares the `exploration` class and declares
  no exception. The failing test it may write is the evidence its research document reports for the
  diagnosis. Removing it would silently drop a capability the triage brief depends on.
- The grant is already narrower than an edit: the same step excludes implementation files. So a
  `triage` run may add a regression test as evidence and may not change the fix.
- Reclassifying `triage` as `work` to make the two agree would widen everything else that class
  permits; the class stays one per role.

`services/backend/prompts/cli/roles/role-edit-stance.test.ts` pins this grant and its exclusion, so
narrowing it is a deliberate edit with a failing test rather than a silent one. Any _other_
non-`work` role whose guidance grants an edit is still a finding under the rule above.

Commands:

```bash
pnpm --dir packages/shared exec vitest run src/domain/agent-role.test.ts
pnpm --dir services/backend exec vitest run prompts/agent-role-classes.test.ts
```

## Related

- [Builtin agent role contracts](agent-role-contracts.md)
- [Agent role classes decision log](../../memory/architecture/agent-role-classes.md)
- [Per-team prompt isolation](../../memory/architecture/team-prompt-isolation.md)
- [Typed document artifacts](../../memory/architecture/document-artifacts.md)
