/**
 * Delegation guidelines section for the planner role.
 *
 * Delegation is template-driven: the planner hands focused slices
 * to the builder using the Delegation Brief.
 */

import type { TeamCompositionConfig } from './team-composition';

type CmdHelper = (subcommand: string) => string;

/** Build a `<cli> <subcommand>` command string with the current room/role context. */
export function buildCmdHelper(cli: string, chatroomIdArg: string, roleArg: string): CmdHelper {
  return (subcommand: string) =>
    `\`${cli} ${subcommand} --chatroom-id=${chatroomIdArg} --role=${roleArg}\``;
}

function getDelegationBriefReference(): string {
  return 'Use the `planner` → `builder` handoff template in the task delivery `<handoff-templates>` section — follow that structure in your handoff message.';
}

function getSoloImplementationGuidelines(cmd: CmdHelper, feedingNote: string): string {
  return `**Implementation Guidelines:**

Break complex features into small, focused slices. For code review guidance, activate the \`code-review\` skill: ${cmd('skill activate code-review')}.

**UI/UX work:** The UI/UX engineer owns the design. Request its markup, classes, and styles, and implement to match them.

**Prompt text:** The prompt engineer owns the wording of agent-facing prompt changes. Apply its proposed text verbatim, then run the snapshot tests its brief names.

- Implement one slice at a time; each slice ≈ one focused review surface.
- Review your own work before moving on; re-validate after rework.
- ${feedingNote}.`;
}

/**
 * Slice heuristics block shared by delegation-guidelines renderers.
 *
 * The architecture sentence refers to the architecture gate only when the gate is rendered
 * alongside it (`architectureGateAvailable`); a fallback team without an architect omits it.
 */
export function getSliceHeuristicsBlock(architectureGateAvailable = true): string {
  const architectureGateInstruction = architectureGateAvailable
    ? 'clear the architecture gate before delegating work that needs an architect recommendation. '
    : '';

  return `**How to slice the work** — think about the phases a human engineer would actually go through to ship the work, then make each phase a slice. Some heuristics:

- **Each slice should name a concrete artifact** ("the X schema", "the Y entity", "the Z endpoint") — not a vague layer ("backend work", "implementation"). Weak builders fail when scope is unbounded.
- **File-level detail, zero ambiguity.** List every file (full paths) and paste snippets until the builder cannot guess wrong — not vague layers ("backend work", "the component").
- **Architecture:** ${architectureGateInstruction}You own slicing and sequencing of builder work, using the architect's proposed sequence as input; the UI/UX engineer owns UI/UX design; the prompt engineer owns the wording of agent-facing prompt text, which you paste into the brief verbatim.
- **Spell out what to avoid** — anti-patterns and recurring mistakes you have seen from builders on similar work (scope creep, wrong abstractions, forbidden refactors).
- **One slice ≈ one focused review surface.** If you can't imagine reviewing it in one sitting, split it.
- **Order by dependency**, not by team convention. A slice should be runnable/testable when its dependencies are done.
- **A slice is shippable only when verified end-to-end** — infra/helper files alone are not a complete slice.
- **Skip phases that don't apply** (e.g., no frontend for a backend-only change, no schema for a pure refactor).`;
}

function getBuilderDelegationGuidelines(
  cmd: CmdHelper,
  delegationBriefRef: string,
  architectureGateAvailable: boolean
): string {
  return `**Delegation Guidelines:**

Break features into small, focused slices, then delegate them to the builder one at a time.

**UI/UX work:** The UI/UX engineer owns the design. Request its markup, classes, and styles for the implementation brief.

**Delegation rule:** If the task requires **any code changes** (new files, edits, deletions), you **must delegate to the builder** — regardless of how small the change is. Asset files (game art or audio, and UI icons or illustrations) and their asset-integration edits go to \`game-asset-designer\` (see **All asset generation via designer**).

**Decision flow:**
\`\`\`mermaid
flowchart TD
    A[Receive task] --> B{Code changes needed?}
    B -->|Yes — any size| D[Clear required gates, then write a Delegation Brief]
    D --> E[Hand off ONE slice to builder]
    E --> F[Review output]
    F -->|Not acceptable| G[Hand back with feedback]
    G --> E
    F -->|Acceptable| H{More slices?}
    H -->|Yes| E
    H -->|No| I[Deliver to user]
    B -->|No: question or clarification only| C[Answer directly → deliver to user]
\`\`\`

**Default: delegate with a Delegation Brief.** ${delegationBriefRef}

${getSliceHeuristicsBlock(architectureGateAvailable)}

**Code review:** Review each builder slice yourself with the code-review skill (${cmd('skill activate code-review')}); hand off to \`reviewer\` before delivery when the \`reviewer\` template's criteria apply.

**Backlog items:** When the task originates from a backlog item, activate the backlog skill: ${cmd('skill activate backlog')}.

**Large or multi-surface revisions:** When refactoring, consolidating, or migrating many call sites, activate the defragmentation skill: ${cmd('skill activate defragmentation')}.

**If stuck:** After 2 failed rework attempts on a slice → replan the slice, or hand off to \`user\` with the blocker and what you need. No partial PR, \`mark-for-review\`, or delivery presented as complete.

**Review loop:**
- Review completed work before moving to the next slice.
- Send back with specific feedback if requirements aren't met.
`;
}

/**
 * Generate the Delegation Guidelines section.
 */
// fallow-ignore-next-line complexity
export function getDelegationGuidelinesSection(
  config: Pick<TeamCompositionConfig, 'hasBuilder'>,
  options?: {
    cli?: string | undefined;
    chatroomId?: string | undefined;
    role?: string | undefined;
    /** Whether the architecture gate is rendered in the same prompt. Defaults to true. */
    architectureGateAvailable?: boolean | undefined;
  }
): string {
  const feedingNote = config.hasBuilder
    ? 'Feed slices to the builder incrementally — one at a time, not all at once'
    : 'When implementing yourself, tackle one layer at a time — avoid large monolithic changes';

  const cli = options?.cli ?? 'chatroom';
  const chatroomIdArg = options?.chatroomId ? `"${options.chatroomId}"` : '<id>';
  const roleArg = options?.role ? `"${options.role}"` : '<role>';
  const cmd = buildCmdHelper(cli, chatroomIdArg, roleArg);

  if (!config.hasBuilder) {
    return getSoloImplementationGuidelines(cmd, feedingNote);
  }

  return getBuilderDelegationGuidelines(
    cmd,
    getDelegationBriefReference(),
    options?.architectureGateAvailable ?? true
  );
}
