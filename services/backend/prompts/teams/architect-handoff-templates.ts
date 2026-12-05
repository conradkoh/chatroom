import {
  getPlanAuthoringInstruction,
  getPlanRequestParagraph,
  type PlanPublishingOptions,
} from './plan-authoring-guidance';
import { getCliInvocation } from '../cli/command-surface';
import {
  getDocumentBodyIntro,
  getDocumentHandoffBody,
  getDocumentPublishGuidance,
} from '../cli/document/guidance';
import { handoffCommand } from '../cli/handoff/command';
import type { HandoffTemplateQuery } from '../cli/handoff-templates/contracts';
import { getCodingStandardsAuditCitationBlock } from '../utils/coding-standards-audit';
import { getFileReferenceGuidanceComment } from '../utils/file-reference-guidance';

function getArchitectRequirements(): string {
  return `
- For Full design, cite repository evidence for domain model/entity ownership, lifecycle, invariants, identifiers and relationships, and service and module boundaries. Cite evidence also for public and internal APIs, function signatures, and ownership of side effects.
- Analyze affected concurrent writers, races, idempotency, ordering and monotonicity, retries, transactions, and failure and recovery behavior.
- For affected reads, specify primary read paths, indexes, projections/read models, query shapes, scan and transaction limits, and invalidation/subscription scope. Account for reactive fanout and bandwidth, including unnecessary re-reads and separation of high-frequency liveness or status fields from lower-frequency identity or configuration fields.
- Specify affected schema, query and mutation shapes, migration/backfill sequence, tests, and verification order.
- For every new or changed interface, name callers, inputs, outputs and the failures each caller must receive. Account for every changed field through the contract propagation map.
- Apply the deletion test to every new module, class, or abstraction: name what complexity would reappear across its callers if it were deleted. A module that fails the test (its callers would be no more complex without it) must be removed from the design.`;
}

/** Body for the entry role delegating design work to the architect. */
export function getEntryPointToArchitectHandoffTemplate(
  query: HandoffTemplateQuery,
  options: PlanPublishingOptions = {}
): string {
  const exampleCli = getCliInvocation({
    surface: query.commandSurface ?? 'main',
    convexUrl: undefined,
  });
  const entryPoint = query.fromRole;
  const planParagraph = options.planPublishing ? `\n\n${getPlanRequestParagraph()}` : '';

  return `The injected \`<user-message>\` is the authoritative request. Use this handoff for a backend contract, API or schema/persistence decision or when the work needs an architect recommendation. Ask for the smallest viable change first, including when revisiting an earlier recommendation. Ask the architect to classify the task and recommend one option.

## Request and evidence
<give the requested outcome and constraints, the reporter's reproduction and expected result for a bug, and the relevant files, decisions and evidence citations>

## Verification constraints
<name the checks and fixtures available in the current session and any environment or access the primary proof will need>

## Reassessment
<for a return visit, cite the prior design and state what changed. After Refactor-first, include what landed, the exact revision, proof of preserved behavior, and the original outcome still pending. If the primary proof or scope/risk decision changed, include the decision and the resulting constraint. Otherwise write \`None.\`>

Publish the design and hand back to \`${entryPoint}\` for coordination.${planParagraph}

\`\`\`bash
${handoffCommand({
  chatroomId: '<chatroom-id>',
  role: 'architect',
  nextRole: entryPoint,
  cli: exampleCli,
})}
\`\`\``;
}

/** Body for the architect returning one recommended design to the entry role. */
export function getArchitectToEntryPointHandoffTemplate(
  query: HandoffTemplateQuery,
  options: PlanPublishingOptions = {}
): string {
  const exampleCli = getCliInvocation({
    surface: query.commandSurface ?? 'main',
    convexUrl: undefined,
  });
  const entryPoint = query.toRole;
  const sharedContractsHeading = `## Shared contracts (${entryPoint}-owned)`;
  const planInstruction = options.planPublishing ? `\n\n${getPlanAuthoringInstruction(query)}` : '';

  return `${getDocumentPublishGuidance({ cli: exampleCli, chatroomId: query.chatroomId, role: 'architect', kind: 'design' })}

${getDocumentBodyIntro('design')}

Complete this design body in order for the recommended work. Use \`Not Applicable.\` only for a genuinely inapplicable section. For Refactor-first, scope the design and any requested plan to the enabling refactor.${planInstruction}

## Summary
<state the original outcome, affected surface, and evidence the entry point needs to understand the recommendation>

## Task classification and recommendation
<name the task kind and the repository evidence for it. Name one recommendation from Minimal fix, Refactor-first, or Full design, and explain the match. For Refactor-first, identify the blocking weakness, the bounded refactor and the behavior it preserves. Ask the entry point to return for the original request's recommendation after verifying the refactor>

## Smallest viable change
<state the smallest change that could satisfy the request, the files or surfaces it would touch, and what it leaves uncovered. If a direct change is fragile or unverifiable, name the specific blocker. If your recommendation goes beyond the baseline, state why and name its added cost. For new durable state, tables, indexes or background work, cite the existing mechanism's limitation and the operational cost>

## Scope/risk trade-off
<when a materially smaller or lower-assurance approach meets the request, state its cost and risk and the recommendation's cost and risk. Ask the entry point to decide which risk to accept. Write exactly \`None observed.\` when there is no material trade-off>

## Goal
<state the one-sentence outcome the recommended work delivers. For Refactor-first, state the refactor outcome>

## Reproduction path
<for a bug, restate the reporter's reproduction and trace the affected path through its post-action writer and reader. Cite the evidence for each step and identify any step you could not confirm. For Refactor-first, identify which part the refactor changes and which behavior it preserves>

## Key Knowledge for High Quality Bar
<cite the inspected repository patterns and apply the checklist to the recommended work>
- Name concrete repository paths, existing abstractions, APIs/types, state/data flow, acceptance criteria, risks, and verification steps.
- Name every seam the design introduces. A test seam is the public interface where a test observes behavior. Substitution in a test is allowed only at a port or adapter boundary (an external dependency injected through a port). Do not mock internal collaborators. Each seam must have a named consumer: a test that substitutes it, or a second real adapter. Do not introduce a seam with neither.
- Check the decision records and documentation for prior decisions about the area being designed. Cite each relevant decision by path and state whether the design preserves it or overturns it, with the reason. Verify each path exists with \`ls\` before citing it.
${getArchitectRequirements()}

## Force Multipliers
<name the existing abstractions, patterns, utilities, and platform conventions to reuse, and state why each reduces implementation risk or duplication>
- Keep the design within the repository's established source-of-truth boundaries and avoid introducing a new registry or abstraction without evidence.

## Contract propagation
<for every new or changed field, give a producer → transformer → consumer → test row with concrete files or symbols. Name the writer, each transformation or direct pass-through, the reader, and the test that observes the propagated value. A field without a named producer is incomplete>

## Files to implement (exhaustive, file-level)
List every file or product surface the implementer must create or modify for the recommended work. Include all required writers and readers from the reproduction path and contract propagation map. Mark each \`(Required)\` or \`(Optional)\`. Give each file's responsibility, affected types or signatures, data boundaries and target code detailed enough to implement without guessing.
${getFileReferenceGuidanceComment()}

### \`<repo-relative/path.ext>\` (Required)
**Change:** <precise add/modify/remove responsibility and why>

\`\`\`text
// Target code, API/type signature, query shape, or migration/backfill step.
// Enough detail that implementation requires no invention.
\`\`\`

<add one block per file; do not collapse multiple files into a directory or vague layer>

${sharedContractsHeading}
<list cross-file interfaces, schemas, API contracts, state/data boundaries, or write exactly \`Not Applicable.\` when genuinely inapplicable>

### Interfaces & types
\`\`\`typescript
// Shared signatures, schemas, query/mutation shapes, or state contracts.
\`\`\`

### Reference snippets
\`\`\`typescript
// Canonical imports, call patterns, or data-flow examples.
\`\`\`

## Requirements (acceptance criteria)
- State one concrete, verifiable outcome per bullet for the recommended work. Include applicable contract, migration and failure behavior. For Refactor-first, pin the behavior the refactor preserves.
- Cover the affected domain, concurrency, read-path, migration and recovery risks with repository tests.
- Verify the implemented user-facing feature or task-delivery path end-to-end. Use unit tests for supporting evidence.

## Verification environment
<name the primary proof and its command or steps, and what can run in this session. Name what requires a disposable daemon, room, browser or other environment. Identify the available target or prerequisite for running proof after implementation. If the primary proof cannot be run, name the gap for the entry point to resolve before implementation>

## What to avoid
- Do not invent APIs, schema fields, query shapes, indexes, or source-of-truth locations when existing repository patterns apply.
- <explicit task-specific anti-patterns, scope boundaries, and migration/source-of-truth pitfalls>

## Skills to activate
- <relevant repository skills and why they apply, or write exactly \`Not Applicable.\` when none apply>

## Out of scope
<name excluded files, flows or behavior. For Refactor-first, name the deferred original work>

## Escalation items for the user
<list only user-owned escalations from the architect guidance. For each, give the decision, why it meets the criteria, the consequences and the recommended default. Write exactly \`None observed.\` when none qualify>

${getDocumentHandoffBody({ kind: 'design', summaryPrompt: 'name the recommendation and its scope. Flag any scope/risk decision or primary proof gap for the entry point. For Refactor-first, state the condition for returning. If plan publishing applies, state whether a plan exists and give its id', auditCitation: getCodingStandardsAuditCitationBlock() })}

\`\`\`bash
${handoffCommand({
  chatroomId: '<chatroom-id>',
  role: 'architect',
  nextRole: entryPoint,
  cli: exampleCli,
})}
\`\`\``;
}
