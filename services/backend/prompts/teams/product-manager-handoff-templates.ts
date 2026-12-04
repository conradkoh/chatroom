import {
  PRD_REQUIREMENT_HEADING_PREFIX,
  PRD_REQUIREMENT_SEPARATOR,
  PRD_SECTION_NAMES,
  PRD_SECTION_ORDER,
  type PrdSectionName,
} from '../../src/domain/prd/prd-template-spec';
import { cliCommand, getCliInvocation } from '../cli/command-surface';
import {
  getDocumentBodyIntro,
  getDocumentHandoffBody,
  getDocumentPublishGuidance,
} from '../cli/document/guidance';
import { handoffCommand } from '../cli/handoff/command';
import type { HandoffTemplateQuery } from '../cli/handoff-templates/contracts';

/** Body for an entry-point role (planner, solo, or coordinator) delegating a product specification to the product manager. */
export function getEntryPointToProductManagerHandoffTemplate(query: HandoffTemplateQuery): string {
  const exampleCli = getCliInvocation({
    surface: query.commandSurface ?? 'main',
    convexUrl: undefined,
  });
  const entryPoint = query.fromRole;

  return `The automatically injected \`<user-message>\` is the authoritative request. Pass the feature request in the user's words, the problem it solves, and who it is for. Include any constraints or decisions already made, and the areas of the app it likely touches. List the domain nouns the product manager must check for existing equivalents in the repository. Ask the product manager for a specification only: do not edit files, implement code, or design the technical architecture.

Use this for a new, ambiguous feature request whose scope is not yet decided. Skip it for small bug fixes and for requests whose scope is already unambiguous, unless a bug fix needs a scope decision.

After completing the PRD, the product manager must publish it and return its id to \`${entryPoint}\` with the normal handoff command.

\`\`\`bash
${handoffCommand({
  chatroomId: '<chatroom-id>',
  role: entryPoint,
  nextRole: 'product-manager',
  cli: exampleCli,
})}
\`\`\``;
}

/**
 * What the product manager writes under each PRD heading. The heading and its
 * order come from `prd-template-spec`, so a rename or reorder lands there only;
 * typing this record by `PrdSectionName` makes a new section a compile error.
 */
function renderPrdSections(cli: string, entryPoint: string): string {
  const bodies: Readonly<Record<PrdSectionName, string>> = {
    summary:
      '<the problem, the recommended scope in two to four sentences, and whether any escalation item blocks planning>',
    problem:
      '<the problem the user is trying to solve, who is affected, and the outcome they want, recovered from the request and relevant history>',
    // The leading blank line puts a blank line between the heading and the first
    // requirement, matching the golden PRD fixture; the other sections sit directly under their heading.
    requirements: [
      '',
      `${PRD_REQUIREMENT_HEADING_PREFIX}R1 ${PRD_REQUIREMENT_SEPARATOR} <requirement title>`,
      '- <what the requirement asks for, in observable terms>',
      '- <how the entry point can check it>',
      '',
      `<one \`### R<n> — <title>\` block per requirement, numbered sequentially from R1, at least one bullet each; run \`${cliCommand(cli, 'document', 'view-template --kind prd')}\` for the skeleton the publisher checks>`,
    ].join('\n'),
    inScope:
      '<every capability, behavior, and state the feature includes. Include the states needed to make it feature complete (loading, empty, error, permissions, and migration of existing data where they apply)>',
    outOfScope:
      '<each excluded or deferred item with a one-line reason; write exactly `None observed.` if nothing is excluded>',
    consistency: `<the existing capabilities the feature must stay consistent with, with concrete paths and symbols as evidence. Where the feature extends or conflicts with existing behavior, say so and record each conflict as a product decision under \`## ${PRD_SECTION_NAMES.decisions}\`. Include the gaps the feature would leave if the proposed scope is not accepted>`,
    uiux: `<if the feature has any UI surface (a new screen, panel, flow, interaction, or visible state), state that \`${entryPoint}\` must get a \`uiux-engineer\` design before any UI work on this feature. Name each surface; do not design layout yourself. If the feature has no UI surface, write exactly \`No UI surface: no uiux-engineer design needed.\`>`,
    decisions:
      '<one `###` per development-scope product decision you made (scope, user stories, in and out of scope, consistency with existing behavior). For each, give the options considered, the recommended default you chose, and a one-line rationale. Write exactly `None observed.` if you made none>',
    openQuestions: `<only items that meet the escalation criteria. Criterion (a): the request is clearly ambiguous or insufficient. No specialist can settle the question from the request, the code, the decision records, or the documentation. Criterion (b): the decision involves deletion, data loss, an irreversible migration, an externally visible or production-affecting action, or spending money. For each, give the options, the consequence of each, and a recommended default. Do not list ordinary product choices here: decide them under \`## ${PRD_SECTION_NAMES.decisions}\`. Write exactly \`None observed.\` if no item meets the criteria>`,
  };

  return PRD_SECTION_ORDER.map((name) => `## ${PRD_SECTION_NAMES[name]}\n${bodies[name]}`).join(
    '\n\n'
  );
}

/** Body for the product manager returning its specification to the entry-point role. */
export function getProductManagerToEntryPointHandoffTemplate(query: HandoffTemplateQuery): string {
  const exampleCli = getCliInvocation({
    surface: query.commandSurface ?? 'main',
    convexUrl: undefined,
  });
  const entryPoint = query.toRole;

  return `${getDocumentPublishGuidance({ cli: exampleCli, chatroomId: query.chatroomId, role: 'product-manager', kind: 'prd' })}

${getDocumentBodyIntro('prd')}

The product manager is advisory and read-only: do not edit files, build, or implement. Base every consistency claim on the existing app behavior you inspected, citing concrete repository paths and symbols, documentation, or decision records. Decide every development-scope product decision yourself with a recommended default and rationale. Return non-development product questions (copy, pricing, opinions, general product talk) to \`${entryPoint}\` in \`## ${PRD_SECTION_NAMES.summary}\`. List a question for the user only if it meets the escalation criteria. Begin with the \`## ${PRD_SECTION_NAMES.summary}\` section, then use the remaining sections below in order. Use \`###\` for sub-items within a section.

${renderPrdSections(exampleCli, entryPoint)}

${getDocumentHandoffBody({ kind: 'prd', summaryPrompt: 'the recommended scope in two to four sentences and whether an escalation item blocks work' })}

\`\`\`bash
${handoffCommand({
  chatroomId: '<chatroom-id>',
  role: 'product-manager',
  nextRole: entryPoint,
  cli: exampleCli,
})}
\`\`\``;
}
