---
type: decision-log
title: Agent role classes
description: One authored permission class per builtin agent role. The shared policy table is the only source of the file-edit rule. The injected class sentence is included, and the audit keeps the guidelines document equal to the code.
tags: [agents, roles, classes, permissions, prompts, testing]
status: active
---

# Agent role classes

## Context

The user's rule — workers may edit files, every other agent may not — existed only as scattered
prompt prose across eight specialist role files. Nothing could audit it, and no consumer knew a role's type. The sidebar, the prompts and any future tooling each had to infer it from prose. A
permission that lives only in prose drifts silently the moment a role file is edited.

## Decisions

1. **Five classes.** `coordination`, `exploration`, `planning`, `review`, `work`. The user named four;
   `coordination` is added because `coordinator`, `specifier` and `planner` are neither exploration,
   planning, review nor work. Folding the coordinator into `planning` hides that it orchestrates
   rather than designs.
2. **`solo` is `work`; `planner` is `coordination`.** Solo implements directly, so it is `work`.
   `planner` coordinates the Duo flow, so it is `coordination`. The rejected alternative was putting
   `solo` in `coordination`, which would deny the file edits it clearly performs.
3. **`prompt-engineer` is `work`, with its stricter guidance preserved.** The user's list classifies
   it as work, so it stays `work`. Its guidance is currently advisory. That is recorded as a
   deliberate narrowing rather than reclassifying the role to `planning` or widening its guidance to
   match the class.
4. **One field on the existing shared metadata plus one small taxonomy module.** `roleClass` joins
   `tags` and `teams` on `packages/shared/src/domain/agent-role.ts`; the class taxonomy, labels and
   policy live in `packages/shared/src/domain/agent-role-class.ts`. A backend-only table was rejected
   because the webapp and the prompts both import shared. One giant `agent-role.ts` was rejected
   because it would mix the role mapping with the policy.
5. **The class is derived client-side.** No new table, query, schema field, migration or API payload.
   A field on the reactive agent-status read model was rejected because the class is static identity
   data, not runtime status.
6. **Audited, not gated.** There is no daemon or backend file-write gate and no tool-permission
   change. A gate was rejected because the backend never sees file writes, and a write gate would
   block legitimate advisory reads.
7. **Class and document kind stay separate axes, checked against each other.** `DOCUMENT_AUTHORS`
   remains the authority for who publishes which kind; the class policy is a permission ceiling the
   audit checks the author matrix against. Deriving `DOCUMENT_AUTHORS` from the class was rejected:
   the axes are not a bijection (`prompt-engineer` is `work` and publishes `design`).
8. **The guidelines document is normative and machine-parsed.** `docs/conventions/agent-role-classes.md`
   carries the table between `<!-- role-classes:start -->` and `<!-- role-classes:end -->`; the
   reasoning lives in this decision log. A prose-only convention document was rejected because it
   drifts from the code. The table's row order is `AGENT_ROLE_CLASSES`, so reordering the taxonomy
   means reordering the rows in the same commit.
9. **The class sentence is rendered in the prompt renderers.** `getRoleGuidanceSection` and
   `composeRoleGuidance` append the rule; `getRoleGuidanceFromContext` stays a pure team-to-base
   resolver. Appending in the resolver was rejected because four dispatch assertions and two guidance
   snapshots pin its identity and exact output. The change would force `toContain` weakenings for a
   rendering concern.
10. **One authored source per rule; a role states only its stance.** The duplicated file-edit
    prohibitions were removed from the seven advisory role bodies, the thirteen identity descriptions
    across the four per-team `role-identity.ts` catalogues, and
    `services/backend/prompts/teams/trio/prompts/specifier.ts`. Each role keeps the stance only it can
    state. The architect hands back one design and does not implement it, and the verifier produces no
    deliverable and runs no builds or linters. The class sentence is the only authored source of
    the file-edit rule. Auditing the two copies together instead was rejected: two sources may
    disagree, and identical copies invite drift.
11. **The `triage` regression-test grant is an accepted exception, recorded rather than violated or
    removed.** `triage` is class `exploration`, whose rule forbids editing repository files, yet
    `services/backend/prompts/cli/roles/triage.ts` step 3 keeps "A focused regression test may be
    written as evidence. Do not edit implementation files." The test it may write is the evidence its
    research document reports for the diagnosis. The same sentence excludes implementation files,
    so the grant is narrower than an edit. Removing it would drop a diagnostic capability, and
    reclassifying `triage` as `work` would widen everything else that class permits. The exception is
    therefore documented in `docs/conventions/agent-role-classes.md` and pinned by
    `services/backend/prompts/cli/roles/role-edit-stance.test.ts`.
12. **A class rule that a role's own guidance limits carries its tiebreaker in the rendered sentence.**
    The renderer appends `fileEditCeilingNote` from the class policy (`work` only) after
    `fileEditRule`, inside the same `**Role class constraint:**` line. It also appends
    `fileEditException` from the role metadata (`triage` only) there. The composer renders the class rule as the last line of
    the guidance, so source adjacency is not what the agent reads. Rejected: a per-role narrowing flag for
    `prompt-engineer` alone (a ceiling is a property of the class, and a per-role list rots on every
    role addition). Also rejected: deleting the `prompt-engineer` stance, because the narrowing is the decision.
    Also rejected: leaving the `triage` grant to source order, because the class rule now renders after the whole body.
13. **The class is a per-row marker in the sidebar, not a section.** One glyph per class sits on the
    role's name line, and the row's accessible label names the class. The permanent roles render as one
    team-ordered list. Every ephemeral role sits behind a single `Ephemeral (n)` disclosure that
    shows or hides all of them. Rejected: class sections (the same change first shipped them), because
    they partitioned the team into per-class blocks and capped the sidebar preview once per class.
    They also turned the one section-wide disclosure into up to five independently toggled ones, so "show all"
    stopped existing. Rejected: a per-row text tag, because the class names do not fit the row width at
    288px and five variable-width tags misalign the chevrons.
14. **Display order is planning → exploration → review → work, and roles sort by name inside a class.**
    `AGENT_ROLE_CLASSES` is that order, `sortAgentRolesByClass` is the only implementation of it, and
    the ephemeral list is the only consumer. Permanent roles keep team order, because a team is
    authored as an ordered list. Reordering its rows by class hides the flow it was authored to
    express. Alphabetical ties make the ephemeral list stable across role additions instead of
    inheriting team order that changes whenever a team is reauthored.
15. **`coordinator` is `work`, with a bounded direct-edit stance.** `coordinator` moved from
    `coordination` to `work` so it handles administrative tasks and small edits itself. Its Trio v2
    guidance states the small-edit boundary: at most one file and 20 changed lines, with no
    application or agent behavior change. Changes outside that boundary go to `prime`, existing-change
    rework goes to `refine`, and only `coordinator` hands off to `user`. The `work` ceiling note
    resolves the narrow stance in the rendered class line. `specifier` and `planner` stay
    `coordination` and stay read-only. Rejected: allowing edits in the `coordination` policy (widens
    `specifier` and `planner`); a `fileEditException` on `coordinator` (the field grants one named
    edit, not a broad allowance, and the coordination sentence still forbids editing); a sixth class
    (duplicates the `work` permission ceiling and churns the label, glyph, table and order); and a
    renderer special case (breaks the one authored source rule in decision 10). The coordinator
    sidebar marker changes from Coordination to Work; the class document-kind ceiling counts
    `design` as well as `note`, while `DOCUMENT_AUTHORS` remains the publishing authority. The Trio
    preset coordinator body keeps its stricter `specifier` route, which the ceiling note resolves.

## Consequences

- A new builtin role fails compilation without a class, because `roleMetadata` is typed
  `satisfies Record<string, AgentRoleMetadata>`.
- A new document kind or author fails the audit when the class ceiling does not allow it.
- The class sentence is one line in each rendered role prompt and one line per role in the
  characterisation snapshots.
- The sidebar derives its ephemeral order and its per-row class marker from
  `sortAgentRolesByClass` and `getAgentRoleClass` with no new data plumbing. No class table, section
  wrapper or schema field exists for the UI.
- `apps/webapp/src/modules/chatroom/components/AgentPanel/AgentPanel.test.tsx` pins the two sidebar
  invariants. Permanent rows render once, in team order, capped at `SIDEBAR_PREVIEW_LIMIT`, and there
  is exactly one ephemeral disclosure for the whole section.
- The duplicated file-edit prohibitions were removed from the seven advisory role bodies (`architect`,
  `product-manager`, `researcher`, `reviewer`, `triage`, `verifier`, `uiux-engineer`). They were also removed from the
  thirteen identity descriptions across the four per-team `role-identity.ts` catalogues. The class
  sentence is the only authored source.
- `services/backend/prompts/cli/roles/role-edit-stance.test.ts` pins each role's surviving stance, the
  class rule it resolves against, and the tiebreaker that follows it. It fails when a forbidden-class
  role loses its class sentence, regrows a removed phrase, or loses a ceiling note. It also fails when a second role
  declares an edit exception. `prompt-engineer` and `coordinator` are the two edit narrowings — `work`
  roles whose own guidance is stricter than the class ceiling. `prompt-engineer` forbids editing; `coordinator`
  limits edits to administrative tasks and small edits. Both prompts render the `work` ceiling note after
  the permission. The narrowing wins. `game-asset-designer` keeps a scope limit on _what_ it edits, not an edit
  prohibition, so it needs no narrowing and renders the same ceiling note.

## Related

- [Agent role classes guidelines](../../docs/conventions/agent-role-classes.md)
- [Per-team prompt isolation](/architecture/team-prompt-isolation.md)
- [Typed document artifacts](/architecture/document-artifacts.md)
