import { cliCommand, getCliInvocation } from '../cli/command-surface';
import {
  getDocumentBodyIntro,
  getDocumentHandoffBody,
  getDocumentPublishGuidance,
} from '../cli/document/guidance';
import { handoffCommand } from '../cli/handoff/command';
import type { HandoffTemplateQuery } from '../cli/handoff-templates/contracts';
import { getFileReferenceGuidanceComment } from '../utils/file-reference-guidance';

function getUiuxEngineerFocus(): string {
  return 'complete user flows, screen and flow drawings, loading/empty/error/success states, component ownership, theme tokens and layout, responsive details, and UI tests';
}

function getUiuxEngineerRequirements(cli: string): string {
  return `
- Specify complete user flows with explicit loading, empty, error, success, disabled, and retry states where applicable.
- For any user-facing workflow, draw each affected screen as an ASCII wireframe and each flow as a Mermaid flowchart. Use the "Screens, Flows, and Layouts" section. Draw each screen at the smallest breakpoint and at every breakpoint whose structure differs, labelling each drawing with its width. Each screen drawing labels every button, input, and link with its exact text and the repository component it uses. Each flow drawing shows the loading, empty, error, success, disabled, and retry transitions that apply.
- The next five bullets apply only to the screens you draw in "Screens, Flows, and Layouts". A design with no drawn screen writes \`Not Applicable.\` there and must not invent numbers to satisfy them.
- Name the surface each breakpoint renders, positively: the sheet, dialog, drawer, or route the reader gets at that width. Naming what a surface must not be does not specify it.
- Give a screen that can exceed one viewport at the smallest breakpoint a space budget in numbers. That budget is the chrome height allowed above the first content and the content height visible before any scroll. It is also the first line of primary content that must be visible without scrolling. Give the same numbers for any larger breakpoint whose chrome differs.
- Give every region its geometry in numbers at the stated breakpoint: position, width, height, and whether it is inset or flush. Use numbers the implementer can apply directly. Give the minimum and maximum height in numbers the region must stay within when its height grows with its content. The phrase "grows with content" is not a height. An adjective such as "full-width column" is not a geometry.
- Decide the structure per breakpoint: for each surface, which elements stay inline, which move behind a control, and which are dropped. One stacking rule repeated at every breakpoint is not a design.
- State how a reader reaches each part of a region that can grow past one screen. Name the control that opens it, where that control sits, and how many interactions it takes.
- Write every invariant as an assertion the implementer and the reviewer can check. State the element, the breakpoint, and the number or exact string it must hold, with the populated and empty cases both stated.
- Define component hierarchy and ownership, props/state/events, data boundaries, and interaction behavior.
- Choose concrete components and icons from the project's existing component library and icon set. Do not propose new libraries, and do not write "use an appropriate component."
- Specify the project's styling utility classes or semantic theme-token classes for layout, spacing, sizing, typography, states, responsive behavior, and dark mode.
- Provide the target HTML markup with exact class attributes and any required CSS/styles in the handoff.
- Specify visual feedback, destructive-action safeguards, exact files/components, and the UI/integration test plan.
- When a review finding or the built surface contradicts this document, publish a revised \`ux-design\` document with \`${cliCommand(cli, 'document', 'revise')}\` that carries the corrected numbers. Cite the new version in the handoff. Do not restate the change as prose in a handoff message.
- Do not propose or require web accessibility implementation work unless the user explicitly requests it.
- Do not generate asset files; the team's implementation role generates any icon or illustration.`;
}

/** Body for the entry role delegating design work to the UI/UX engineer. */
export function getEntryPointToUiuxEngineerHandoffTemplate(query: HandoffTemplateQuery): string {
  const exampleCli = getCliInvocation(undefined);
  const entryPoint = query.fromRole;

  return `The automatically injected \`<user-message>\` is the authoritative request. Add only concise context that the UI/UX Engineer needs to design within the existing repository and team scope.

Provide the request, relevant constraints, the files or product surfaces that need inspection, and the devices and breakpoints the design must cover. Name the smallest viewport that must work. Ask for one evidence-backed design focused on ${getUiuxEngineerFocus()}.

After completing the design, the \`uiux-engineer\` must hand it back to \`${entryPoint}\` with the normal handoff command, then stop. It must not implement the design or delegate further work.

\`\`\`bash
${handoffCommand({
  chatroomId: '<chatroom-id>',
  role: 'uiux-engineer',
  nextRole: entryPoint,
  cli: exampleCli,
})}
\`\`\``;
}

/** Body for the UI/UX engineer returning one recommended design to the entry role. */
export function getUiuxEngineerToEntryPointHandoffTemplate(query: HandoffTemplateQuery): string {
  const exampleCli = getCliInvocation(undefined);
  const entryPoint = query.toRole;
  const sharedContractsHeading = `## Shared contracts (${entryPoint}-owned)`;

  return `${getDocumentPublishGuidance({ cli: exampleCli, chatroomId: query.chatroomId, role: 'uiux-engineer', kind: 'ux-design' })}

${getDocumentBodyIntro('ux-design')}

This is an advisory handback: do not implement code, edit files, spawn subagents, present alternatives, or expand scope. The injected \`<handoff-templates>\` block is the authoritative structure for this handoff; complete every section in order. Use \`Not Applicable.\` only when a section is genuinely inapplicable, with no explanation or filler.

## Summary
<describe the design problem being solved, the repository/product surface where it fits, and the evidence-backed context; do not refer to hidden session text>

## Goal
<state the one-sentence outcome this design delivers>

## Key Knowledge for High Quality Bar
<cite the inspected repository patterns and complete the UI/UX engineer checklist below; do not provide a high-level essay>
- Produce exactly one recommended design for ${getUiuxEngineerFocus()}.
- Name concrete repository paths, existing components/tokens, props/state/events, data boundaries, acceptance criteria, risks, and verification steps.
${getUiuxEngineerRequirements(exampleCli)}

## Screens, Flows, and Layouts
<required for a user-facing workflow; write exactly \`Not Applicable.\` for a non-visual change>

### Flow: <flow name>
\`\`\`mermaid
flowchart TD
  <one node per screen or state; each edge labelled with the user action or system event that triggers it; include the loading, empty, error, success, disabled, and retry states that apply>
\`\`\`

### Screen: <screen name> (\`<route or entry point>\`)
\`\`\`text
<ASCII wireframe: the layout regions, headings, and every button, input, and link labelled with its exact text, with the repository component in brackets, for example [Button variant="destructive"]. Draw the smallest breakpoint first, then every breakpoint whose structure differs, labelling each drawing with its width. Show the empty, loading, and error variants as separate drawings if they change the layout.>
\`\`\`
- Surface: <the one surface the reader gets at each breakpoint, named positively — sheet, dialog, drawer, or its own route — and the chrome it carries>
- Space budget: <numbers for the smallest breakpoint: the chrome height above the first content and the content height visible before any scroll. State the first line of primary content that must be visible without scrolling. Write \`Not Applicable.\` when the screen fits one viewport>
- Structure: <per breakpoint: the elements that stay inline, the elements that move behind a control, and the elements that are dropped>
- Reach: <for each region that can grow past one screen: the control that reaches the rest, where it sits, and how many interactions it takes. Write \`Not Applicable.\` when no region can exceed one screen>
- States: <loading, empty, error, success, disabled, retry — which apply and how each changes the layout>
- Responsive: <breakpoint behavior, one line per breakpoint that changes the layout. Each line names the surface and gives the region geometry in numbers: position, width, height, inset or flush>

<repeat one ### Flow block per flow and one ### Screen block per screen; do not collapse several screens into one drawing>

## Force Multipliers
<name the existing components, patterns, tokens, utilities, and platform conventions to reuse, and state why each reduces implementation risk or duplication>
- Keep the design within the repository's established source-of-truth boundaries and avoid introducing a new registry or abstraction without evidence.

## Files to implement (exhaustive, file-level)
List every file or product surface the implementer must create or modify. Mark each \`(Required)\` or \`(Optional)\`. For every file, give the exact responsibility, exported types/signatures/props, state/data/event boundaries, component hierarchy, and target utility or theme-token snippet detailed enough to implement without guessing.
${getFileReferenceGuidanceComment()}

### \`<repo-relative/path.ext>\` (Required)
**Change:** <precise add/modify/remove responsibility and why>

\`\`\`text
// Target HTML markup, exact class attributes, and required CSS/styles.
// Include component hierarchy and props/state/events needed for implementation.
\`\`\`

<add one block per file; do not collapse multiple files into a directory or vague layer>

${sharedContractsHeading}
<list cross-file interfaces, component/data contracts, state boundaries, or write exactly \`Not Applicable.\` when genuinely inapplicable>

### Interfaces & types
\`\`\`typescript
// Shared props, state, events, query shapes, or interaction contracts.
\`\`\`

### Reference snippets
\`\`\`tsx
// Canonical component imports, hook usage, or layout examples.
\`\`\`

## Requirements (acceptance criteria)
- <one assertion per bullet. State the element, the breakpoint, and the number or exact string it must hold, so the reviewer can measure the built surface against it. Include exact states, interactions, classes/tokens, and per-breakpoint geometry>
- Include UI and integration test coverage for the design's risk areas.
- Verify the implemented user-facing feature end-to-end; unit tests alone are insufficient.

## What to avoid
- Do not implement code or edit files as the UI/UX engineer; this handoff is advisory only.
- Do not present alternative designs, generic advice, or requirements without concrete evidence and file-level consequences.
- Do not invent components, props, tokens, interaction behavior, or source-of-truth locations when existing repository patterns apply.
- <explicit task-specific anti-patterns, scope boundaries, and destructive-action/source-of-truth pitfalls>

## Skills to activate
- <relevant repository skills and why they apply, or write exactly \`Not Applicable.\` when none apply>

## Out of scope
- <explicit files, flows, behavior, or migration work the implementer must not touch>

${getDocumentHandoffBody({ kind: 'ux-design', summaryPrompt: 'the flow and surfaces designed, and what the implementer must not invent' })}

\`\`\`bash
${handoffCommand({
  chatroomId: '<chatroom-id>',
  role: 'uiux-engineer',
  nextRole: entryPoint,
  cli: exampleCli,
})}
\`\`\``;
}
