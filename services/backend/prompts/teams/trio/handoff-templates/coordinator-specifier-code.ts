/**
 * Key: `trio:coordinator->specifier@code` (bucket `code`).
 * Coordinator → specifier work-package brief. Body only: the pair resolver prepends
 * the recipient callout and the title line.
 */

import { cliCommand, getCliInvocation } from '../../../cli/command-surface';
import { getDocumentPrecedenceLine } from '../../../cli/document/guidance';
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getFileReferenceGuidanceComment } from '../../../utils/file-reference-guidance';
import { getDelegationBriefIntro } from '../../../utils/handoff-section-guidance';

/**
 * Returns the work-package brief the coordinator sends to the specifier.
 * The specifier cannot contact specialists, so the package must cite every
 * document it depends on; the specifier reads each by id. The specifier makes
 * exactly one builder pass, so the package must be deliverable in one brief;
 * the coordinator cites only the plan phases this package carries.
 */
export function getCoordinatorSpecifierCodeTemplate(query: HandoffTemplateQuery): string {
  const exampleCli = getCliInvocation({
    surface: query.commandSurface ?? 'main',
    convexUrl: undefined,
  });
  return `Instructions (not part of the message): Delegate one work package to the \`specifier\`. A package is a group of requirements one builder pass can deliver and verify: the specifier writes ONE builder brief, makes one builder handoff, reviews, and reports. It cannot run more passes or plan phases; you own grouping, sequencing and rework. State the outcome, the grouped requirements, specialist decisions, delivery expectations and what earlier packages delivered. Builder passes are slow — it may be a while before you hear back. Do not size passes or write file-level code instructions. Clear every required gate first (researcher, triage, architect, uiux-engineer, game-asset-designer) and cite each specialist's document as \`<id>@<version>\` — the specifier reads it and cannot contact those roles. Each package starts the specifier in a fresh session: cite every document the package depends on; the \`## Documents\` list is what it reads.

${getDelegationBriefIntro()}

\`\`\`markdown
## Summary
<the user's intent in plain terms and where this package fits in the larger task>

## Goal
<one sentence: the outcome this work package delivers>

## User requirements
<the requirements grouped into THIS package, quoted or paraphrased, each with its source message id>

## Documents
<one line per document the package depends on: \`<documentId>@<version>\` — <kind> — <ownerRole> — <what it governs in this package>; a plan is \`<planId>#Pn\` — plan — architect — the phases this package carries; or \`None — the user's message is the source.\`>
${getDocumentPrecedenceLine(exampleCli)}
${getFileReferenceGuidanceComment()}

## Scope
- In scope: <surfaces and behaviors>
- Out of scope: <later packages, surfaces, and behaviors the specifier and builder must not touch>

## Behaviour changes and pinned tests
<for each existing behaviour this package changes: the behaviour, the test that asserts the old one, and the document and requirement id (\`<documentId>@<version>\`, or \`R<n>\`) that authorises the change; or \`None — no existing behaviour changes.\`>

## Plan phases
<planId>#Pn, … — omit this section entirely when the task has no plan

## Prior deliveries
<earlier packages in this task: report message ids, what landed, and open items; or \`Nothing yet.\`>

## Rework findings (prior delivery)
<message id of the specifier, reviewer, or verifier report and the blocking findings to fix (paste each with file and line where known); or \`None.\`>

## Acceptance criteria
- <verifiable outcome; include at least one end-to-end check>

## Delivery expectations
<commit, branch, push, and PR expectations from the user; or \`None stated.\`>

## History pointers
<message ids or a \`--page-id\` the specifier should download (page ids come from \`${cliCommand(exampleCli, 'messages', 'pages')}\`), including the latest package report when this package continues a task; or \`None.\`>
\`\`\``;
}
