/**
 * Unit tests for role-specific handoff templates.
 *
 * Full inline snapshots (with delivery-time CLI params) let PR reviewers audit
 * every line of each template — including HTML comment hints — without opening
 * integration tests. Structural invariants (no optional fields, resolver dispatch)
 * are asserted separately.
 */

import { describe, expect, test } from 'vitest';

import {
  getGroundingReferenceBlock,
  pairCarriesGroundingReference,
} from '../../../prompts/cli/grounding/reference';
import { getUserReplyTemplate } from '../../../prompts/cli/handoff/user-reply-template';
import {
  getHandoffTemplate,
  listHandoffTemplatePairs,
} from '../../../prompts/cli/handoff-templates';
import { getHandoffRecipientVisibilityCallout } from '../../../prompts/native/handoff-visibility';
import { getBuilderPlannerCodeTemplate } from '../../../prompts/teams/duo/handoff-templates/builder-planner-code';
import { getPlannerBuilderCodeTemplate } from '../../../prompts/teams/duo/handoff-templates/planner-builder-code';
import { getHandoffTemplateTitleLine } from '../../../prompts/utils/handoff-section-guidance';
import {
  handoffTemplateDeliveryParams,
  resolveDeliveredHandoffTemplate,
} from '../../helpers/handoff-template-fixtures';

/**
 * Compose the rendered template the way the pair resolver does: callout, pair
 * title line, then the getter body. Keeps "exact prose" assertions meaningful
 * now that getters return body text only.
 */
function composePairTemplate(
  pair: { teamId: string; fromRole: string; toRole: string },
  body: string
): string {
  const grounding = pairCarriesGroundingReference(pair)
    ? getGroundingReferenceBlock({ toRole: pair.toRole })
    : null;
  return [
    getHandoffRecipientVisibilityCallout(pair.toRole),
    getHandoffTemplateTitleLine(pair),
    body,
    ...(grounding ? [grounding] : []),
  ].join('\n\n');
}

describe('handoff-templates > resolver', () => {
  const rigidDesignBriefHeadings = [
    '## Summary',
    '## Goal',
    '## Key Knowledge for High Quality Bar',
    '## Force Multipliers',
    '## Files to implement (exhaustive, file-level)',
    '## Shared contracts',
    '## Requirements (acceptance criteria)',
    '## What to avoid',
    '## Skills to activate',
    '## Out of scope',
  ];

  test.each([
    ['duo', 'architect', 'planner'],
    ['duo', 'uiux-engineer', 'planner'],
    ['solo', 'architect', 'solo'],
    ['solo', 'uiux-engineer', 'solo'],
  ] as const)('%s handback uses the rigid design brief for %s', (teamId, role, target) => {
    const template = getHandoffTemplate({ teamId, fromRole: role, toRole: target });

    expect(template).not.toBeNull();
    for (const heading of rigidDesignBriefHeadings) expect(template).toContain(heading);
    expect(template).toContain(`--next-role="${target}"`);
  });

  test('architect design brief requires domain, concurrency, read-model, reactive fanout, and migration detail', () => {
    const template = getHandoffTemplate({ fromRole: 'architect', toRole: 'planner' });

    expect(template).toMatch(/domain model|entity ownership/i);
    expect(template).toMatch(/service and module boundaries|public and internal APIs/i);
    expect(template).toMatch(/concurrent writers|idempotency|ordering and monotonicity/i);
    expect(template).toMatch(/primary read paths|indexes|projections\/read models/i);
    expect(template).toMatch(/reactive fanout|bandwidth/i);
    expect(template).toMatch(/high-frequency|low-frequency/i);
    expect(template).toMatch(/migration\/backfill|schema.*query.*mutation/i);
    expect(template).toMatch(/tests|verification order/i);
    expect(template).toContain('For Full design, cite repository evidence');
    expect(template).toContain(
      'Apply the deletion test to every new module, class, or abstraction'
    );
  });

  test('UI/UX design brief requires complete flows, interaction detail, concrete styling, and tests', () => {
    const template = getHandoffTemplate({ fromRole: 'uiux-engineer', toRole: 'planner' });

    expect(template).toMatch(/loading, empty, error, success/i);
    expect(template).toMatch(
      /Do not propose or require web accessibility implementation work unless the user explicitly requests it/i
    );
    expect(template).not.toMatch(
      /keyboard shortcuts|focus order|focus restoration|accessible semantics|accessibility test/i
    );
    expect(template).toMatch(/component hierarchy and ownership|props\/state\/events/i);
    expect(template).toMatch(/component library and icon set/i);
    expect(template).toMatch(/theme-token|styling utility classes/i);
    expect(template).toMatch(/responsive breakpoints|responsive behavior/i);
    expect(template).toMatch(/UI\/integration test plan/i);
  });

  test('resolves planner → builder to the delegation brief', () => {
    expect(getHandoffTemplate({ fromRole: 'planner', toRole: 'builder' })).toBe(
      composePairTemplate(
        { teamId: 'duo', fromRole: 'planner', toRole: 'builder' },
        getPlannerBuilderCodeTemplate({ fromRole: 'planner', toRole: 'builder' })
      )
    );
  });

  test('resolves planner → user to the report template', () => {
    expect(getHandoffTemplate({ fromRole: 'planner', toRole: 'user' })).toBe(
      composePairTemplate(
        { teamId: 'duo', fromRole: 'planner', toRole: 'user' },
        getUserReplyTemplate({ role: 'planner' })
      )
    );
  });

  test('resolves builder → planner to the work-complete template', () => {
    expect(getHandoffTemplate({ fromRole: 'builder', toRole: 'planner' })).toBe(
      composePairTemplate(
        { teamId: 'duo', fromRole: 'builder', toRole: 'planner' },
        getBuilderPlannerCodeTemplate({ fromRole: 'builder', toRole: 'planner', role: 'builder' })
      )
    );
  });

  test('is case-insensitive on role names', () => {
    expect(getHandoffTemplate({ fromRole: 'Planner', toRole: 'USER' })).toBe(
      composePairTemplate(
        { teamId: 'duo', fromRole: 'planner', toRole: 'user' },
        getUserReplyTemplate({ role: 'planner' })
      )
    );
  });

  test('returns null for role pairs without a specialized template', () => {
    expect(getHandoffTemplate({ fromRole: 'builder', toRole: 'user' })).toBeNull();
    expect(getHandoffTemplate({ fromRole: 'planner', toRole: 'designer' })).toBeNull();
  });

  test('resolves solo → user to the solo report template', () => {
    const params = handoffTemplateDeliveryParams('solo');
    expect(
      getHandoffTemplate({ teamId: 'solo', fromRole: 'solo', toRole: 'user', ...params })
    ).toBe(
      composePairTemplate(
        { teamId: 'solo', fromRole: 'solo', toRole: 'user' },
        getUserReplyTemplate(params)
      )
    );
  });

  test('configured ephemeral role pairs use the generic fallback', () => {
    expect(getHandoffTemplate({ fromRole: 'planner', toRole: 'enhancer' })).toBeNull();
    expect(getHandoffTemplate({ fromRole: 'enhancer', toRole: 'planner' })).toBeNull();
    expect(getHandoffTemplate({ teamId: 'solo', fromRole: 'solo', toRole: 'enhancer' })).toBeNull();
    expect(getHandoffTemplate({ teamId: 'solo', fromRole: 'enhancer', toRole: 'solo' })).toBeNull();
  });

  test('architect and UI/UX pairs resolve role-specific design templates', () => {
    expect(getHandoffTemplate({ fromRole: 'planner', toRole: 'architect' })).toMatch(
      /## Request and evidence/
    );
    expect(getHandoffTemplate({ fromRole: 'architect', toRole: 'planner' })).toMatch(
      /## Task classification and recommendation/
    );
    expect(getHandoffTemplate({ fromRole: 'planner', toRole: 'uiux-engineer' })).toMatch(
      /complete user flows|responsive details/i
    );
    expect(getHandoffTemplate({ fromRole: 'uiux-engineer', toRole: 'planner' })).toMatch(
      /UI\/UX Engineer/i
    );
  });
  test('delivery params match direct getter calls for duo planner → user', () => {
    const params = handoffTemplateDeliveryParams('planner');
    expect(
      getHandoffTemplate({ teamId: 'duo', fromRole: 'planner', toRole: 'user', ...params })
    ).toBe(
      composePairTemplate(
        { teamId: 'duo', fromRole: 'planner', toRole: 'user' },
        getUserReplyTemplate(params)
      )
    );
  });

  test('delivery params match direct getter calls for duo builder → planner', () => {
    const params = handoffTemplateDeliveryParams('builder');
    expect(
      getHandoffTemplate({ teamId: 'duo', fromRole: 'builder', toRole: 'planner', ...params })
    ).toBe(
      composePairTemplate(
        { teamId: 'duo', fromRole: 'builder', toRole: 'planner' },
        getBuilderPlannerCodeTemplate({ fromRole: 'builder', toRole: 'planner', ...params })
      )
    );
  });
});

describe('handoff-templates > full template snapshots (delivery params)', () => {
  test('duo planner → user', () => {
    const template = resolveDeliveredHandoffTemplate({
      teamId: 'duo',
      fromRole: 'planner',
      toRole: 'user',
      role: 'planner',
    });
    expect(template).toMatchInlineSnapshot(`
      "> ⚠️ **Template notice — not part of the message. Do not copy this notice into your handoff.**
      > Recipient visibility: the user receives only the text inside your \`handoff --next-role="user"\` command, plus any \`notify-user\` notices you sent earlier in this task. It cannot see anything you write in this agent session (including direct replies), or tool output. Put your complete deliverable in the handoff message.

      Handoff template \`planner\` → \`user\` (copy only the body sections below; do not copy this line, the notice, or the instructions after the body):

      Instructions (not part of the message): write a concise reply. Keep the structured detail in the delivery reports and cite them. Do not paste report sections, handoff XML, proofs, or placeholder text. Apply the \`language\` skill to the reply.

      Write ## Decisions only when an open decision needs the user to choose now at high severity. Include only a decision that still changes what the user receives. Start every item with \`[high]\`. Exclude a settled decision, an informational tradeoff, and a \`[medium]\` or \`[low]\` item. State a lower-severity open decision in the outcome paragraph.

      Write ## Risks only when the chatroom-task changed repository code, tests, configuration, or agent prompt text. Treat a changed file, a commit hash, or a pull request as that evidence. An answer, a review, a documentation-only change, or a chatroom document does not qualify. Summarize only the risks the user may not know. Examples are a behavior change beyond the request, an untested path, a manual step, and remaining debt. Do not repeat the outcome paragraph. Do not include an item that needs the user to decide now. State a risk outside an implementation pass in the outcome paragraph.

      Read the specifier report decisions sections: Key Technical Decisions, Key Tradeoffs, and Unresolved Decisions. Read the specifier report risk sections: Not delivered, Deviations from the work package, Tech Debt Observed, and Manual steps. Read the builder report sections Anomalies, Blockers / questions, and Notes for review. Read the verifier's Missing or unmet items and each specialist Escalation item.

      Use your own item when no source records one and the item meets the section condition. Skip a source that does not exist. Take only \`[high]\` and \`[medium]\` tech debt. Start each bullet with \`[high]\`, \`[medium]\`, or \`[low]\`. Use \`[high]\` when the item blocks the outcome or needs the user to decide now. Use \`[medium]\` when the item needs attention soon. Use \`[low]\` for a minor note. Order each list from highest to lowest severity. Write a section only when at least one entry meets that section's condition. Omit a section and its heading when it has no entry. Do not write the same item in both sections. Do not write \`None.\` or an empty heading. Write the outcome in the opening paragraph.
      \`\`\`markdown
      <the concise response the user should see: the outcome in plain conversational sentences>

      <only when a high open decision remains>
      ## Decisions
      - [high] <the open decision, and what the user's choice changes>

      <only after an implementation pass>
      ## Risks
      - [medium] <the risk the user may not know, and what it affects>

      <optional: \`Full report: <documentId>@<version>\` for each delivery report, one per line>
      \`\`\`"
    `);
  });

  test('duo builder → planner', () => {
    const template = resolveDeliveredHandoffTemplate({
      teamId: 'duo',
      fromRole: 'builder',
      toRole: 'planner',
      role: 'builder',
    });
    expect(template).toMatchInlineSnapshot(`
      "> ⚠️ **Template notice — not part of the message. Do not copy this notice into your handoff.**
      > Recipient visibility: the \`planner\` agent receives only the text inside your \`handoff --next-role="planner"\` command. It cannot see anything you write in this agent session, or tool output. Put your complete deliverable in the handoff message.

      Handoff template \`builder\` → \`planner\` (copy only the body sections below; do not copy this line, the notice, or the instructions after the body):

      Publish this as your \`note\` document BEFORE you run \`handoff\`, because publishing needs an active task. Publish it even when the request did not name one. Write the body below to a file and run:

      \`\`\`bash
      CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom document publish --chatroom-id="000000000000010002chatroom_rooms" --role="builder" --kind note --from-file <path>
      \`\`\`

      It prints \`Cite as: <documentId>@<version>\`; cite exactly that string in the handoff. Use \`CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom document revise --chatroom-id="000000000000010002chatroom_rooms" --role="builder" --document-id "<documentId>" --from-file <path>\` when the owner asks you to update it, and \`CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom document view-template --kind note\` for the \`note\` template the publisher checks.

      The document body — publish this, then cite its id. The planner reads it by id and never needs it repeated:

      Instructions (not part of the message): complete every section below. Do not omit sections, principles, or XML wrappers.

      When a section has no content, write exactly \`Not Applicable.\` — no explanation, no em-dash, no additional text.

      \`\`\`markdown
      # Delivery report: <brief title>

      ## Summary
      <what was implemented or attempted, in plain terms>

      ## Template Disclosure Confirmation
      - [ ] I confirm that I have seen this template at the start of this task, before implementing or modifying any code
      - [ ] I confirm that I've read and followed the role guidance before starting any work
      <!-- Role guidance is static for your role and does not change between tasks. Run once if needed: \`CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom get-role-guidance --chatroom-id="000000000000010002chatroom_rooms" --role="builder"\`. You do not need to re-read it on every task if you have already read it once. -->

      ## Proof of Principles
      <!-- REQUIRED: Complete every principle below. Write an explanation for each, or write exactly "Not Applicable." with no explanation when the principle does not apply. Do not omit this section or skip any principle bullet. -->
      - **Semantic Consistency:** <how this work demonstrates semantic consistency, or exactly "Not Applicable.">
      <!-- Semantic Consistency: the organization of the code, the code and the functionality of the code use a consistent and well maintained set of terms. -->

      - **Organization & Maintainability:** <how this work demonstrates organization & maintainability, or exactly "Not Applicable.">
      <!-- Organization & Maintainability: a small change in requirements must result in a small change in code in a small number of files and folders. -->

      - **Reducing Optionality:** <how this work demonstrates reducing optionality, or exactly "Not Applicable.">
      <!-- Reducing Optionality: code contains the minimum number of code paths to support the functionality required presently. -->

      - **Static Evaluability and Provability:** <how this work demonstrates static evaluability and provability, or exactly "Not Applicable.">
      <!-- Static Evaluability and Provability: the system's behavior must be provably correct by looking at the source code, then automated tests, then manual tests, in this order. -->

      - **No Revisit:** <how this work demonstrates no revisit, or exactly "Not Applicable.">
      <!-- No Revisit: implemented in a way so the user does not have to revisit this implementation again. -->

      - **Leave It Better:** <how this work demonstrates leave it better, or exactly "Not Applicable.">
      <!-- Leave It Better: leave the code in a slightly better state than before when touching files. -->

      - **Documented Constraints:** <how this work demonstrates documented constraints, or exactly "Not Applicable.">
      <!-- Documented Constraints: the code written must also have documentation in comments that indicate the constraints that the code satisfies. -->

      ## Proof of Completion
      - [ ] I confirm the delegation brief is fully met: all (Required) files done, verified end-to-end, acceptance criteria pass
      <!-- Reference the ## Goal and ## Requirements (acceptance criteria) sections from the planner handoff you received. State the delegation goal and confirm it was achieved. -->
      <!-- File references (clickable in workspace UI): use repo-relative paths with a file extension — e.g. \`src/path/to/foo.ts\` or [src/foo.ts](src/foo.ts). Avoid absolute paths, file:// prefixes, and paths without / or extension. -->
      - \`src/path/to/file.ts\` — <what changed and why>
      <evidence the goal was met — list every file you modified; for each behavior the brief's \`## Test seams\` section names a seam for: the test name, the seam it calls, the failure output observed before the implementation, and the passing output after>

      ## Code Change Verification
      - [ ] I confirm that the lightweight checks (typecheck and lint) ran on the code I changed
      - [ ] I confirm that every verification kind the brief marked \`required\` ran, and I recorded its command and result below
      - [ ] I confirm that every verification kind the brief marked \`not applicable\` is recorded below with the brief's reason
      Record each kind below, in this order, with its command and result. Typecheck and lint always run: record their command and result only. If either cannot run, put the blocker under \`## Blockers / questions\` and do not write \`not run\` here. For every other kind, write \`not run: <reason>\` or \`not applicable: <the brief's reason>\`.
      - \`typecheck\` — <ran: command → result>
      - \`lint\` — <ran: command → result>
      - \`unit tests\` — <ran: command → result | not run: reason | not applicable: the brief's reason>
      - \`integration tests\` — <ran: command → result | not run: reason | not applicable: the brief's reason>
      - \`e2e\` — <ran: command → result | not run: reason | not applicable: the brief's reason>

      ## Timing report
      <!-- REQUIRED. Record the wall-clock duration of each activity you performed, as m:ss or h:mm:ss. Measure with timestamps (for example \`date +%s\` before and after each step). Write \`not run\` for an activity you did not perform and \`not applicable\` when it does not apply to this brief. Do not omit a row. Typecheck and lint always run, so record their duration. If either cannot run, it is a blocker under \`## Blockers / questions\`, not a \`not run\` row. -->
      <!-- Ordering: sort the rows that have a duration by duration, descending, so the slowest activity is the first data row. Put each \`not run\` and \`not applicable\` row after the timed rows, in the order listed here. Keep \`Total\` as the last row. Replace the Other activity row with one row per other activity you performed, or with \`| Other activities | not applicable |\` when there were none. -->
      | Activity | Duration |
      |---|---|
      | Brief reading | <duration or \`not run\`> |
      | Implementation (code and tests written) | <duration or \`not run\`> |
      | Typecheck | <duration> |
      | Lint | <duration> |
      | Unit tests | <duration, \`not run\`, or \`not applicable\` |
      | Integration tests | <duration, \`not run\`, or \`not applicable\` |
      | E2E | <duration, \`not run\`, or \`not applicable\` |
      | Commits | <duration or \`not run\`> |
      | Push and PR | <duration, \`not run\`, or \`not applicable\`> |
      | Other activity: <activity name> | <duration> |
      | Total | <duration> |

      Slowest activity and why: <activity name, then one phrase why it was slowest>

      ## Anomalies
      <!-- REQUIRED. List each anomaly you hit during the run. Examples are a flaky or retried test, a nondeterministic failure, an unexpected test failure, or an environment or tooling problem. For each one, give the observed evidence (the command, the exact error or failing assertion, and how many runs failed or passed). Also give a proposed fix, or state why no fix is proposed, or write exactly "Not Applicable." with no explanation. Do not omit this section. -->
      - <anomaly>: <observed evidence>; proposed fix: <fix, or "none proposed: <reason>">

      ## Blockers / questions
      <!-- REQUIRED. List blockers, or write exactly "Not Applicable." with no explanation. Do not omit this section. -->
      <anything needing planner decision>

      ## Notes for review
      <!-- REQUIRED. List review notes, or write exactly "Not Applicable." with no explanation. Do not omit this section. -->
      <specific areas for planner to check; any test written at a seam other than the one the brief's \`## Test seams\` section named, and why>
      \`\`\`

      The handoff body — this is the whole message. The substance is in the document:

      \`\`\`markdown
      ## Summary
      <the outcome in two or three conversational sentences: what was delivered or attempted, the verification result, and any blocker>

      ## Document ids
      - \`<documentId>@<version>\` — \`note\` — <what it governs for the planner>

      ## Escalation items
      <each item that meets the escalation criteria, as it appears in the document's own question section; or \`None observed.\`>
      \`\`\`"
    `);
  });

  test('duo planner → builder (CLI)', () => {
    const template = resolveDeliveredHandoffTemplate({
      teamId: 'duo',
      fromRole: 'planner',
      toRole: 'builder',
      role: 'planner',
      nativeIntegration: false,
    });
    expect(template).toMatchInlineSnapshot(`
      "> ⚠️ **Template notice — not part of the message. Do not copy this notice into your handoff.**
      > Recipient visibility: the \`builder\` agent receives only the text inside your \`handoff --next-role="builder"\` command. It cannot see anything you write in this agent session, or tool output. Put your complete deliverable in the handoff message.

      Handoff template \`planner\` → \`builder\` (copy only the body sections below; do not copy this line, the notice, or the instructions after the body):

      **Delegation Brief** — paste into the handoff message. Include every field that applies. **Omit fields that do not apply** — do not write \`Not Applicable\` as filler.

      **Before you delegate:** if this slice introduces anything not yet grounded in the repository (a new library, API, external platform behavior, or an unresolved choice that depends on missing facts), hand off to \`researcher\` first. Delegate only after its brief returns. Skip this when the \`researcher\` template's skip condition applies. The \`researcher\` handoff template defines the criteria.

      **Bug fixes:** if this slice fixes a reported bug, delegate only after a \`triage\` report for that bug has returned. Build the brief from its root cause and proposed fix. The \`triage\` handoff template defines the investigation.

      **Division of labor:** Clear the architecture gate before delegating work that needs an architect recommendation. You (planner) own slicing and sequencing of builder work. The UI/UX engineer owns UI/UX design. Include its target markup, classes, styles, and screen and flow drawings in UI implementation briefs; the builder implements the components.

      **Detail bar:** Specify down to **every file** the builder will create or modify (full repo paths). Include code snippets — types, signatures, stubs, or target implementations — until a competent builder **cannot misinterpret** what to write. Vague layers ("update the backend", "fix the component") are not acceptable.

      **Test seams:** Fill \`## Test seams\` in the brief body for each behavior the slice changes. See the \`test-seam\` glossary term for what a seam is.

      Guidance for you (not part of the message): Keep one slice ≈ one focused review surface. Delegate slices incrementally — one at a time, not all at once. In the brief body, set the \`## Verification flags\` scope to \`focused\` for each slice. Set it to \`round-final\` for the final slice, which runs the full pass once.

      \`\`\`\`markdown
      ## Summary
      <brief context for this delegation slice — what problem it solves and where it fits in the larger task>

      ## Goal
      <one sentence: the outcome this slice delivers>

      ## Key Knowledge for High Quality Bar
      <details that would move the implementation from good to excellent and delightful — domain context, user expectations, edge cases, naming, UX polish, invariants the builder must preserve>

      ## Force Multipliers
      <choices that greatly simplify the solution while preserving long-term maintainability — reuse existing abstractions, avoid unnecessary layers, leverage platform conventions>
      - Each builder delegation starts a fresh session automatically — the builder does not continue prior context.

      ## Files to implement (exhaustive, file-level)
      List **every** file in this slice. Mark each file **(Required)** or **(Optional)** — all Required files must land before PR. For each file, state the exact change and paste the code the builder must match (no guessing).
      <!-- File references (clickable in workspace UI): use repo-relative paths with a file extension — e.g. \`src/path/to/foo.ts\` or [src/foo.ts](src/foo.ts). Avoid absolute paths, file:// prefixes, and paths without / or extension. -->

      ### \`src/path/to/file.ts\`
      **Change:** <precisely what to add, modify, or remove in this file>

      \`\`\`typescript
      // Target code: exports, types, function bodies, component skeleton, query/mutation shape, etc.
      // Enough that the builder can implement this file without inventing structure
      \`\`\`

      ### \`src/path/to/other-file.ts\`
      **Change:** <...>

      \`\`\`typescript
      // ...
      \`\`\`

      (Add one ### block per file. If this slice touches only one file, still use the ### header.)

      ## Shared contracts (planner-owned)
      Cross-file types, interfaces, or patterns that apply beyond a single file. Omit if everything is already specified per-file above.

      ### Interfaces & types
      \`\`\`typescript
      // Shared signatures, schemas, props, or DB shapes
      \`\`\`

      ### Reference snippets
      \`\`\`typescript
      // Canonical call patterns, hook usage, imports, or wiring between files
      \`\`\`

      ## Requirements (acceptance criteria)
      - <verifiable outcome the builder can self-check>
      - Name at least one end-to-end evidence that the feature works: a CLI run, an API call, a UI action, or the template render. Unit tests alone are insufficient for new features. When the brief marks \`e2e\` \`not applicable\`, the Requirements must name which of these alternatives is the end-to-end evidence.

      ## Test seams
      - <behavior>: seam <public interface or port>; catches <what>; misses <what>
      - or: no test seam — <reason>
      - For each named seam: write a failing test first, then make it pass (red-green). If the seam is \`no test seam\`, delete this line.

      ## Verification flags
      Mark each kind \`required\` or \`not applicable: <reason>\`. The builder runs every \`required\` kind with the command shown, always runs typecheck and lint, and records each \`not applicable\` kind in its hand-back.
      Scope: <\`focused\` | \`round-final\`> — replace the placeholder with this brief's scope and keep only that definition below.
      - \`focused\` — each run covers only the test files and workspaces that touch this brief's files.
      - \`round-final\` — each run covers the full scope: the full unit suite and full integration suite of every workspace this brief changed. The run also includes typecheck and lint of those workspaces (lint across the whole repository), and every e2e spec this brief affects.
      - \`typecheck\` — **required**. Lightweight: the builder always runs it, so never mark it \`not applicable\`. Command: \`<typecheck command>\`
      - \`lint\` — **required**. Lightweight: the builder always runs it, so never mark it \`not applicable\`. Command: \`<lint command>\`
      - \`unit tests\` — **required** or **not applicable: <reason>**. Command: \`<unit test command> <test files in scope>\`
      - \`integration tests\` — **required** or **not applicable: <reason>**. Command: \`<integration test command> <integration specs in scope>\`
      - \`e2e\` — **required** or **not applicable: <reason>**. Command: \`<e2e test command> <specs in scope>\`
      \`<workspace>\` and \`<package>\` are placeholders: replace them with the project's own directory and package name. Take every other command, flag, and file list from the target repository's package scripts or its agent guidance files. Do not hand off the brief while it still contains a \`<…>\` placeholder.

      ## What to avoid
      - <anti-patterns, recurring mistakes, or scope creep for this slice — be explicit>
      - Do not test private methods or mock internal collaborators. A test that breaks on refactor while behavior is unchanged is wrong.
      - Do not derive expected values by re-running the code's own formula. Take them from a known-good literal, a worked example, or the spec.
      - <e.g. "Do not add new abstractions", "Do not refactor unrelated files", "Do not change existing public APIs">

      ## Skills to activate
      - e.g. \`chatroom skill activate code-review --chatroom-id=<id> --role=builder\`

      ## Out of scope
      - <files or areas the builder must NOT touch in this slice>

      \`\`\`\`

      ### Grounding reference
      Add this section to your message. Replace the placeholder with the id of the newest grounding message you published for this request, or write \`None.\`.

      \`\`\`markdown
      ## Grounding
      Grounding ID: <groundingId>, or \`None.\`
      Read it: \`CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom grounding read --chatroom-id="000000000000010002chatroom_rooms" --role="builder" --grounding-id="<groundingId>"\`
      It records factual observations from an earlier pass.
      \`\`\`"
    `);
  });

  test('duo planner → builder (native)', () => {
    const template = resolveDeliveredHandoffTemplate({
      teamId: 'duo',
      fromRole: 'planner',
      toRole: 'builder',
      role: 'planner',
      nativeIntegration: true,
    });
    expect(template).toMatchInlineSnapshot(`
      "> ⚠️ **Template notice — not part of the message. Do not copy this notice into your handoff.**
      > Recipient visibility: the \`builder\` agent receives only the text inside your \`handoff --next-role="builder"\` command. It cannot see anything you write in this agent session, or tool output. Put your complete deliverable in the handoff message.

      Handoff template \`planner\` → \`builder\` (copy only the body sections below; do not copy this line, the notice, or the instructions after the body):

      **Delegation Brief** — paste into the handoff message. Include every field that applies. **Omit fields that do not apply** — do not write \`Not Applicable\` as filler.

      **Before you delegate:** if this slice introduces anything not yet grounded in the repository (a new library, API, external platform behavior, or an unresolved choice that depends on missing facts), hand off to \`researcher\` first. Delegate only after its brief returns. Skip this when the \`researcher\` template's skip condition applies. The \`researcher\` handoff template defines the criteria.

      **Bug fixes:** if this slice fixes a reported bug, delegate only after a \`triage\` report for that bug has returned. Build the brief from its root cause and proposed fix. The \`triage\` handoff template defines the investigation.

      **Division of labor:** Clear the architecture gate before delegating work that needs an architect recommendation. You (planner) own slicing and sequencing of builder work. The UI/UX engineer owns UI/UX design. Include its target markup, classes, styles, and screen and flow drawings in UI implementation briefs; the builder implements the components.

      **Detail bar:** Specify down to **every file** the builder will create or modify (full repo paths). Include code snippets — types, signatures, stubs, or target implementations — until a competent builder **cannot misinterpret** what to write. Vague layers ("update the backend", "fix the component") are not acceptable.

      **Test seams:** Fill \`## Test seams\` in the brief body for each behavior the slice changes. See the \`test-seam\` glossary term for what a seam is.

      Guidance for you (not part of the message): Keep one slice ≈ one focused review surface. Delegate slices incrementally — one at a time, not all at once. In the brief body, set the \`## Verification flags\` scope to \`focused\` for each slice. Set it to \`round-final\` for the final slice, which runs the full pass once.

      \`\`\`\`markdown
      ## Summary
      <brief context for this delegation slice — what problem it solves and where it fits in the larger task>

      ## Goal
      <one sentence: the outcome this slice delivers>

      ## Key Knowledge for High Quality Bar
      <details that would move the implementation from good to excellent and delightful — domain context, user expectations, edge cases, naming, UX polish, invariants the builder must preserve>

      ## Force Multipliers
      <choices that greatly simplify the solution while preserving long-term maintainability — reuse existing abstractions, avoid unnecessary layers, leverage platform conventions>
      - Each builder delegation starts a fresh session automatically — the builder does not continue prior context.

      ## Files to implement (exhaustive, file-level)
      List **every** file in this slice. Mark each file **(Required)** or **(Optional)** — all Required files must land before PR. For each file, state the exact change and paste the code the builder must match (no guessing).
      <!-- File references (clickable in workspace UI): use repo-relative paths with a file extension — e.g. \`src/path/to/foo.ts\` or [src/foo.ts](src/foo.ts). Avoid absolute paths, file:// prefixes, and paths without / or extension. -->

      ### \`src/path/to/file.ts\`
      **Change:** <precisely what to add, modify, or remove in this file>

      \`\`\`typescript
      // Target code: exports, types, function bodies, component skeleton, query/mutation shape, etc.
      // Enough that the builder can implement this file without inventing structure
      \`\`\`

      ### \`src/path/to/other-file.ts\`
      **Change:** <...>

      \`\`\`typescript
      // ...
      \`\`\`

      (Add one ### block per file. If this slice touches only one file, still use the ### header.)

      ## Shared contracts (planner-owned)
      Cross-file types, interfaces, or patterns that apply beyond a single file. Omit if everything is already specified per-file above.

      ### Interfaces & types
      \`\`\`typescript
      // Shared signatures, schemas, props, or DB shapes
      \`\`\`

      ### Reference snippets
      \`\`\`typescript
      // Canonical call patterns, hook usage, imports, or wiring between files
      \`\`\`

      ## Requirements (acceptance criteria)
      - <verifiable outcome the builder can self-check>
      - Name at least one end-to-end evidence that the feature works: a CLI run, an API call, a UI action, or the template render. Unit tests alone are insufficient for new features. When the brief marks \`e2e\` \`not applicable\`, the Requirements must name which of these alternatives is the end-to-end evidence.

      ## Test seams
      - <behavior>: seam <public interface or port>; catches <what>; misses <what>
      - or: no test seam — <reason>
      - For each named seam: write a failing test first, then make it pass (red-green). If the seam is \`no test seam\`, delete this line.

      ## Verification flags
      Mark each kind \`required\` or \`not applicable: <reason>\`. The builder runs every \`required\` kind with the command shown, always runs typecheck and lint, and records each \`not applicable\` kind in its hand-back.
      Scope: <\`focused\` | \`round-final\`> — replace the placeholder with this brief's scope and keep only that definition below.
      - \`focused\` — each run covers only the test files and workspaces that touch this brief's files.
      - \`round-final\` — each run covers the full scope: the full unit suite and full integration suite of every workspace this brief changed. The run also includes typecheck and lint of those workspaces (lint across the whole repository), and every e2e spec this brief affects.
      - \`typecheck\` — **required**. Lightweight: the builder always runs it, so never mark it \`not applicable\`. Command: \`<typecheck command>\`
      - \`lint\` — **required**. Lightweight: the builder always runs it, so never mark it \`not applicable\`. Command: \`<lint command>\`
      - \`unit tests\` — **required** or **not applicable: <reason>**. Command: \`<unit test command> <test files in scope>\`
      - \`integration tests\` — **required** or **not applicable: <reason>**. Command: \`<integration test command> <integration specs in scope>\`
      - \`e2e\` — **required** or **not applicable: <reason>**. Command: \`<e2e test command> <specs in scope>\`
      \`<workspace>\` and \`<package>\` are placeholders: replace them with the project's own directory and package name. Take every other command, flag, and file list from the target repository's package scripts or its agent guidance files. Do not hand off the brief while it still contains a \`<…>\` placeholder.

      ## What to avoid
      - <anti-patterns, recurring mistakes, or scope creep for this slice — be explicit>
      - Do not test private methods or mock internal collaborators. A test that breaks on refactor while behavior is unchanged is wrong.
      - Do not derive expected values by re-running the code's own formula. Take them from a known-good literal, a worked example, or the spec.
      - <e.g. "Do not add new abstractions", "Do not refactor unrelated files", "Do not change existing public APIs">

      ## Skills to activate
      - e.g. \`chatroom skill activate code-review --chatroom-id=<id> --role=builder\`

      ## Out of scope
      - <files or areas the builder must NOT touch in this slice>

      \`\`\`\`

      ### Grounding reference
      Add this section to your message. Replace the placeholder with the id of the newest grounding message you published for this request, or write \`None.\`.

      \`\`\`markdown
      ## Grounding
      Grounding ID: <groundingId>, or \`None.\`
      Read it: \`CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom grounding read --chatroom-id="000000000000010002chatroom_rooms" --role="builder" --grounding-id="<groundingId>"\`
      It records factual observations from an earlier pass.
      \`\`\`"
    `);
  });

  test('solo → user', () => {
    const template = resolveDeliveredHandoffTemplate({
      teamId: 'solo',
      fromRole: 'solo',
      toRole: 'user',
      role: 'solo',
    });
    expect(template).toMatchInlineSnapshot(`
      "> ⚠️ **Template notice — not part of the message. Do not copy this notice into your handoff.**
      > Recipient visibility: the user receives only the text inside your \`handoff --next-role="user"\` command, plus any \`notify-user\` notices you sent earlier in this task. It cannot see anything you write in this agent session (including direct replies), or tool output. Put your complete deliverable in the handoff message.

      Handoff template \`solo\` → \`user\` (copy only the body sections below; do not copy this line, the notice, or the instructions after the body):

      Instructions (not part of the message): write a concise reply. Keep the structured detail in the delivery reports and cite them. Do not paste report sections, handoff XML, proofs, or placeholder text. Apply the \`language\` skill to the reply.

      Write ## Decisions only when an open decision needs the user to choose now at high severity. Include only a decision that still changes what the user receives. Start every item with \`[high]\`. Exclude a settled decision, an informational tradeoff, and a \`[medium]\` or \`[low]\` item. State a lower-severity open decision in the outcome paragraph.

      Write ## Risks only when the chatroom-task changed repository code, tests, configuration, or agent prompt text. Treat a changed file, a commit hash, or a pull request as that evidence. An answer, a review, a documentation-only change, or a chatroom document does not qualify. Summarize only the risks the user may not know. Examples are a behavior change beyond the request, an untested path, a manual step, and remaining debt. Do not repeat the outcome paragraph. Do not include an item that needs the user to decide now. State a risk outside an implementation pass in the outcome paragraph.

      Read the specifier report decisions sections: Key Technical Decisions, Key Tradeoffs, and Unresolved Decisions. Read the specifier report risk sections: Not delivered, Deviations from the work package, Tech Debt Observed, and Manual steps. Read the builder report sections Anomalies, Blockers / questions, and Notes for review. Read the verifier's Missing or unmet items and each specialist Escalation item.

      Use your own item when no source records one and the item meets the section condition. Skip a source that does not exist. Take only \`[high]\` and \`[medium]\` tech debt. Start each bullet with \`[high]\`, \`[medium]\`, or \`[low]\`. Use \`[high]\` when the item blocks the outcome or needs the user to decide now. Use \`[medium]\` when the item needs attention soon. Use \`[low]\` for a minor note. Order each list from highest to lowest severity. Write a section only when at least one entry meets that section's condition. Omit a section and its heading when it has no entry. Do not write the same item in both sections. Do not write \`None.\` or an empty heading. Write the outcome in the opening paragraph.
      \`\`\`markdown
      <the concise response the user should see: the outcome in plain conversational sentences>

      <only when a high open decision remains>
      ## Decisions
      - [high] <the open decision, and what the user's choice changes>

      <only after an implementation pass>
      ## Risks
      - [medium] <the risk the user may not know, and what it affects>

      <optional: \`Full report: <documentId>@<version>\` for each delivery report, one per line>
      \`\`\`"
    `);
  });
});

describe('handoff-templates > concise user replies', () => {
  test.each([
    ['duo', 'planner'],
    ['solo', 'solo'],
  ] as const)('%s %s → user uses the concise reply', (teamId, fromRole) => {
    const template = getHandoffTemplate({ teamId, fromRole, toRole: 'user' });
    expect(template).toContain('Instructions (not part of the message): write a concise reply');
    expect(template).toContain('Write the outcome in the opening paragraph.');
    expect(template).not.toContain('<handoff-proofs>');
    expect(template).not.toContain('## Proof of Completion');
  });

  test('internal pairs keep their single code body', () => {
    const template = getHandoffTemplate({ teamId: 'duo', fromRole: 'planner', toRole: 'builder' });
    expect(template).toContain('## Files to implement');
    expect(template).toContain('## Requirements (acceptance criteria)');
  });
});

describe('handoff-templates > pair-addressed rendering invariants', () => {
  const allPairs = [...listHandoffTemplatePairs('duo'), ...listHandoffTemplatePairs('solo')];

  test('all 34 permanent pairs render one callout followed by exactly one pair title line', () => {
    expect(allPairs).toHaveLength(34);

    for (const pair of allPairs) {
      const label = `${pair.teamId}:${pair.fromRole}->${pair.toRole}`;
      const template = getHandoffTemplate({
        ...handoffTemplateDeliveryParams(pair.fromRole),
        teamId: pair.teamId,
        fromRole: pair.fromRole,
        toRole: pair.toRole,
      });
      expect(template, label).not.toBeNull();
      const rendered = template as string;

      expect(
        rendered.startsWith(
          `${getHandoffRecipientVisibilityCallout(pair.toRole)}\n\n${getHandoffTemplateTitleLine(pair)}`
        ),
        label
      ).toBe(true);
      expect(rendered.match(/^Handoff template `/gm) ?? [], label).toHaveLength(1);
      expect(rendered, label).not.toContain('Handoff template for');
    }
  });
});

describe('handoff-templates > invariants', () => {
  const deliveredTemplates: [string, string | null][] = [
    [
      'duo planner → user',
      resolveDeliveredHandoffTemplate({
        teamId: 'duo',
        fromRole: 'planner',
        toRole: 'user',
        role: 'planner',
      }),
    ],
    [
      'duo builder → planner',
      resolveDeliveredHandoffTemplate({
        teamId: 'duo',
        fromRole: 'builder',
        toRole: 'planner',
        role: 'builder',
      }),
    ],
    [
      'duo planner → builder (CLI)',
      resolveDeliveredHandoffTemplate({
        teamId: 'duo',
        fromRole: 'planner',
        toRole: 'builder',
        role: 'planner',
        nativeIntegration: false,
      }),
    ],
    [
      'solo → user',
      resolveDeliveredHandoffTemplate({
        teamId: 'solo',
        fromRole: 'solo',
        toRole: 'user',
        role: 'solo',
      }),
    ],
  ];

  for (const [label, template] of deliveredTemplates) {
    test(`${label} instructs omitting inapplicable sections`, () => {
      expect(template).toBeTruthy();
      if (label.includes('→ user')) {
        expect(template).toContain('concise response the user should see');
      } else if (label.includes('→ builder')) {
        expect(template).toMatch(/Omit fields that do not apply/);
      } else {
        expect(template).toMatch(/complete every section/);
      }
      expect(template).not.toMatch(/do not delete the section/i);
    });

    test(`${label} is markdown (fenced code block)`, () => {
      if (label.includes('→ user')) {
        expect(template).toContain('concise response the user should see');
      } else {
        expect(template).toContain('```markdown');
      }
    });
  }

  test('builder → planner includes delegation-brief HTML comment for proof of completion', () => {
    const template = resolveDeliveredHandoffTemplate({
      teamId: 'duo',
      fromRole: 'builder',
      toRole: 'planner',
      role: 'builder',
    });
    expect(template).toContain(
      '<!-- Reference the ## Goal and ## Requirements (acceptance criteria) sections from the planner handoff you received. State the delegation goal and confirm it was achieved. -->'
    );
    expect(template).toContain(
      'all (Required) files done, verified end-to-end, acceptance criteria pass'
    );
  });

  test('builder → planner includes verified end-to-end completion checkboxes', () => {
    const template = resolveDeliveredHandoffTemplate({
      teamId: 'duo',
      fromRole: 'builder',
      toRole: 'planner',
      role: 'builder',
    });
    expect(template).toContain('verified end-to-end');
    expect(template).toContain('(Required) files done');
  });

  test('planner → user uses the concise reply template', () => {
    const template = resolveDeliveredHandoffTemplate({
      teamId: 'duo',
      fromRole: 'planner',
      toRole: 'user',
      role: 'planner',
    });
    expect(template).toContain('Instructions (not part of the message): write a concise reply');
    expect(template).not.toContain('## Proof of Completion');
  });

  test('solo → user uses the concise reply template', () => {
    const template = resolveDeliveredHandoffTemplate({
      teamId: 'solo',
      fromRole: 'solo',
      toRole: 'user',
      role: 'solo',
    });
    expect(template).toContain('Instructions (not part of the message): write a concise reply');
    expect(template).not.toContain('## Proof of Completion');
  });

  test('planner → user reply omits role setup instructions', () => {
    const template = resolveDeliveredHandoffTemplate({
      teamId: 'duo',
      fromRole: 'planner',
      toRole: 'user',
      role: 'planner',
    });
    expect(template).not.toContain('get-role-guidance');
  });

  test('user reply templates do not include internal report sections', () => {
    for (const role of ['planner', 'solo'] as const) {
      const template = resolveDeliveredHandoffTemplate({
        teamId: role === 'solo' ? 'solo' : 'duo',
        fromRole: role,
        toRole: 'user',
        role,
      });
      expect(template).toContain('concise response the user should see');
      expect(template).not.toContain('## Unresolved Decisions');
    }
  });

  test('builder → planner includes verified end-to-end completion checkboxes', () => {
    const template = resolveDeliveredHandoffTemplate({
      teamId: 'duo',
      fromRole: 'builder',
      toRole: 'planner',
      role: 'builder',
    });
    expect(template).toContain('verified end-to-end');
    expect(template).toContain('(Required) files done');
  });

  test('planner → user reply stays concise', () => {
    const template = resolveDeliveredHandoffTemplate({
      teamId: 'duo',
      fromRole: 'planner',
      toRole: 'user',
      role: 'planner',
    });
    expect(template).toContain('concise response the user should see');
  });

  test('planner → builder requires verified end-to-end acceptance criteria', () => {
    const template = resolveDeliveredHandoffTemplate({
      teamId: 'duo',
      fromRole: 'planner',
      toRole: 'builder',
      role: 'planner',
      nativeIntegration: false,
    });
    expect(template).toContain('Unit tests alone are insufficient for new features');
    expect(template).toContain('(Required)');
  });

  test('planner → builder points ungrounded slices to the researcher before delegating', () => {
    const template = getPlannerBuilderCodeTemplate({ fromRole: 'planner', toRole: 'builder' });
    expect(template).toContain('**Before you delegate:**');
    expect(template).toContain('`researcher`');
  });

  test('planner → builder requires a triage report before delegating bug fixes', () => {
    const template = getPlannerBuilderCodeTemplate({ fromRole: 'planner', toRole: 'builder' });
    expect(template).toContain('**Bug fixes:**');
    expect(template).toContain('`triage` report');
  });
});
