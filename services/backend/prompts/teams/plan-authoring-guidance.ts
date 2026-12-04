/**
 * Shared plan-authoring text for the specialist handoff templates.
 *
 * A plan is optional and only the architect publishes one. The coordinator asks
 * for one only when the user asked for a plan or the work is ordered by a
 * release. The architect publishes it before its handoff.
 */

import { PLAN_AUTHOR_ROLE } from '../../src/domain/entities/document';
import { cliCommand, getCliInvocation } from '../cli/command-surface';
import type { HandoffTemplateQuery } from '../cli/handoff-templates/contracts';
import { planPublishCommand } from '../cli/plan/command';

export interface PlanPublishingOptions {
  /** Trio only: appends the `Plan: required` request / plan-publishing instruction. Default false. */
  planPublishing?: boolean;
}

/** Coordinator-side paragraph: when to ask the architect for a plan. */
export function getPlanRequestParagraph(): string {
  return `**Plan (optional — default none).** Add \`Plan: required\` plus the reason ONLY when the user asked for a plan or the work is ordered by a release. Otherwise ask for the design only.`;
}

/** Architect-side instruction: how and when the architect publishes a plan before its handoff. */
export function getPlanAuthoringInstruction(query: HandoffTemplateQuery): string {
  const exampleCli = getCliInvocation({
    surface: query.commandSurface ?? 'main',
    convexUrl: undefined,
  });
  const publishCommand = planPublishCommand({
    cli: exampleCli,
    commandSurface: query.commandSurface,
    chatroomId: query.chatroomId,
    role: PLAN_AUTHOR_ROLE,
  });

  return `When the request says \`Plan: required\`: after the design is complete and BEFORE you run \`handoff\` (publishing needs an active task), run \`${cliCommand(exampleCli, 'plan', 'view-template')}\`. Fill it with ordered phases. Each phase is a deliverable the coordinator can place in a package. A package carries one or more phases, and a phase is never split across packages. The Sources section cites the request and your design. Publish it with the command below, and write \`Plan ID: <planId>\` as the first line of \`## Summary\`. Do not publish otherwise.

\`\`\`bash
${publishCommand}
\`\`\``;
}
