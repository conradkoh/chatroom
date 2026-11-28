/**
 * Plan template: the markdown an agent fills in and publishes with
 * `chatroom plan publish`.
 *
 * The skeleton is generated from the same constants the parser enforces
 * (`plan-template-spec.ts`), so the documented structure cannot drift from the
 * accepted grammar.
 *
 * Unlike handoff templates there is no role pair and no chat/code variant: a
 * plan has no recipient. `nativeIntegration` is accepted for parity with the
 * other template generators and does not change the text — every harness
 * publishes through the CLI.
 */

import type { CommandSurface } from '../command-surface';
import { planPublishCommand, planReadCommand } from './command';
import {
  PLAN_HEADINGS,
  PLAN_NONE_ALLOWED_PHASE_SECTIONS,
  PLAN_NONE_ALLOWED_SECTIONS,
  PLAN_NONE_TOKEN,
  PLAN_PHASE_SEPARATOR,
  PLAN_PHASE_SECTION_NAMES,
  PLAN_REQUIRED_PHASE_SECTIONS,
  PLAN_SECTION_NAMES,
  planPhaseHeading,
  planPhaseSectionHeading,
  planSectionHeading,
} from '../../../src/domain/plan/plan-template-spec';

export interface PlanTemplateParams {
  nativeIntegration?: boolean | undefined;
  /** Resolved invocation for the real commands (`chatroom` by default). */
  cli?: string | undefined;
  /** Surface for placeholder examples, which never carry the env prefix (default `main`). */
  commandSurface?: CommandSurface | undefined;
}

function phaseListEntry(id: string, title: string): string {
  return `- ${id} ${PLAN_PHASE_SEPARATOR} ${title}`;
}

/** Plan-level Constraints demonstrates the `None.` allowance. */
function planConstraintsLine(): string {
  return PLAN_NONE_ALLOWED_SECTIONS.includes('constraints')
    ? `- ${PLAN_NONE_TOKEN}`
    : '- <constraint>';
}

function skeletonLines(): string[] {
  const none = `- ${PLAN_NONE_TOKEN}`;
  return [
    `${PLAN_HEADINGS.title}<plan title>`,
    '',
    planSectionHeading('sources'),
    '- <user request message id and the specialist brief ids this plan builds on>',
    '',
    planSectionHeading('requirements'),
    '- <requirement>',
    '',
    planSectionHeading('constraints'),
    planConstraintsLine(),
    '',
    planSectionHeading('phases'),
    phaseListEntry('P1', '<phase 1 title>'),
    phaseListEntry('P2', '<phase 2 title>'),
    '',
    planSectionHeading('phaseDetails'),
    '',
    planPhaseHeading('P1', '<phase 1 title>'),
    '',
    planPhaseSectionHeading('dependsOn'),
    none,
    '',
    planPhaseSectionHeading('requirements'),
    '- <what this phase delivers>',
    '',
    // Per-phase Constraints may render `- None.` (PLAN_NONE_ALLOWED_PHASE_SECTIONS).
    planPhaseSectionHeading('constraints'),
    none,
    '',
    planPhaseSectionHeading('acceptance'),
    '- <observable done-condition, including one end-to-end check>',
    '',
    planPhaseHeading('P2', '<phase 2 title>'),
    '',
    planPhaseSectionHeading('dependsOn'),
    '- P1',
    '',
    planPhaseSectionHeading('requirements'),
    '- <what this phase delivers>',
    '',
    planPhaseSectionHeading('constraints'),
    '- <phase 2 constraint>',
    '',
    planPhaseSectionHeading('acceptance'),
    '- <observable done-condition, including one end-to-end check>',
    '',
    planSectionHeading('remarks'),
    '<optional: revisions and which delegated phases are unchanged, replaced, or dropped — omit this section when empty>',
  ];
}

function noneAllowedSummary(): string {
  return [
    ...PLAN_NONE_ALLOWED_SECTIONS.map((name) => PLAN_SECTION_NAMES[name]),
    ...PLAN_NONE_ALLOWED_PHASE_SECTIONS.map((name) => `phase ${PLAN_PHASE_SECTION_NAMES[name]}`),
  ].join(', ');
}

function requiredPhaseSectionsSummary(): string {
  return PLAN_REQUIRED_PHASE_SECTIONS.map((name) => PLAN_PHASE_SECTION_NAMES[name]).join(', ');
}

export function getPlanTemplate(params: PlanTemplateParams = {}): string {
  const cli = params.cli ?? 'chatroom';
  const commandSurface = params.commandSurface ?? 'main';

  return [
    'Instructions (not part of the message): fill in every <placeholder> and keep the heading order below.',
    'Publish the fenced markdown as the plan body with:',
    '',
    planPublishCommand({ cli, commandSurface }),
    '',
    'Read the whole plan back with:',
    planReadCommand({ cli }),
    '',
    'Read one phase back with:',
    planReadCommand({ cli, phase: 'P2' }),
    '',
    `Every phase needs ${requiredPhaseSectionsSummary()}. "${PLAN_NONE_TOKEN}" is allowed only for: ${noneAllowedSummary()}.`,
    'Phases are referenced as <planId>#Pn — report the plan id the publish command returns.',
    'Each phase is one deliverable the coordinator can place in a work package; a phase is not a builder pass.',
    '',
    '```markdown',
    ...skeletonLines(),
    '```',
  ].join('\n');
}
