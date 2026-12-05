import type { api } from '@workspace/backend/convex/_generated/api';
import type { FunctionReturnType } from 'convex/server';

import { formatTimestampFull } from '../../../utils/chatroomTimestamp';

/**
 * Exact UI copy and provenance formatting for the prompt record. No component
 * invents a string; every user-visible word lives here.
 *
 * Types are derived from the generated backend API so the webapp can never drift
 * from the read/availability shapes it consumes.
 */
export type PromptRecordView = FunctionReturnType<typeof api.promptRecords.getRecord>;
export type PromptRecord = Extract<PromptRecordView, { kind: 'record' }>;
export type PromptRecordDelivery = PromptRecord['delivery'];
export type PromptSystemArtifact = PromptRecord['systemPrompt'];
export type PromptDeliveryPromptArtifact = PromptRecord['deliveryPrompt'];
export type PromptTemplateArtifact = PromptRecord['handoffTemplate'];
export type SystemFormat = Extract<PromptSystemArtifact, { kind: 'captured' }>['format'];

const SYSTEM_FORMAT_LABEL: Record<SystemFormat, string> = {
  dedicated_system: 'Dedicated system prompt',
  combined_init: 'Combined init prompt',
  inline_system: 'Inline system prompt',
};

const DELIVERY_KIND_LABEL: Record<PromptRecordDelivery['kind'], string> = {
  native_inject: 'Native harness injection',
  cli_get_next_task: 'CLI get-next-task',
};

export const PROMPT_RECORD_COPY = {
  title: 'System prompt record',
  subtitle: "Read-only record. Not today's prompt code.",
  sectionSystem: 'System prompt',
  sectionDelivery: 'Task delivery prompt',
  sectionTemplate: 'Handoff template',
  // Mobile switcher only: the group label and the three short segment labels.
  switcherLabel: 'Prompt record artifacts',
  switcherSystem: 'System',
  switcherDelivery: 'Delivery',
  switcherTemplate: 'Template',
  loading: 'Loading prompt record',
  loadError: "Couldn't load this prompt record.",
  retry: 'Retry',
  notFoundTitle: 'This message is no longer available.',
  notFoundBody: 'It may have been removed from this room.',
  notDeliveredTitle: 'Not delivered to an agent',
  notDeliveredBody: 'No agent received this message, so no prompt was sent.',
  notCapturedTitle: 'Not captured',
  notCapturedBody: 'No prompt text was saved for this message.',
  emptySystemNotCaptured: 'No system prompt was captured for this handoff.',
  emptySystemNone: 'No Chatroom system prompt was sent to this agent.',
  emptyDelivery: 'No delivery prompt was captured for this handoff.',
  emptyTemplateNotCaptured: 'No handoff template was captured for this handoff.',
  emptyTemplateNone: 'No handoff template exists for this pair.',
  emptyTemplateNotApplicable: 'No handoff template applies to a user message.',
} as const;

/** `Captured <time>` for text, `Observed <time>` for an explicit absence. */
function capturedLabel(at: number, kind: 'captured' | 'observed'): string {
  return `${kind === 'captured' ? 'Captured' : 'Observed'} ${formatTimestampFull(at)}`;
}

/** The row's own send time, shown on the terminal states. */
export function sentLabel(at: number): string {
  return `Sent ${formatTimestampFull(at)}`;
}

/**
 * `Delivered to builder · claude-sdk` (harness omitted when unknown).
 *
 * Deliberately no delivery kind and no time: the Task delivery prompt section meta
 * already carries the kind, and the terminal `not_captured` state uses
 * `deliveryProvenanceWithTime`, which keeps both.
 */
export function deliveryProvenanceLabel(delivery: PromptRecordDelivery): string {
  const parts = [`Delivered to ${delivery.role}`];
  if (delivery.harness) parts.push(delivery.harness);
  return parts.join(' · ');
}

/**
 * `Delivered to builder · CLI get-next-task · 3rd Dec 2026, 9:41am`
 *
 * Provenance plus the delivery kind and the probe's own time, with **no capture verb**: the
 * terminal `not_captured` state is the one place this line is used, and `Captured` under a
 * "Not captured" heading claims the opposite of what happened.
 */
export function deliveryProvenanceWithTime(delivery: PromptRecordDelivery): string {
  return [
    deliveryProvenanceLabel(delivery),
    DELIVERY_KIND_LABEL[delivery.kind],
    formatTimestampFull(delivery.deliveredAt),
  ].join(' · ');
}

/** `''` means "render no meta line". */
export function systemMeta(artifact: PromptSystemArtifact): string {
  if (artifact.kind === 'no_system_prompt') return capturedLabel(artifact.capturedAt, 'observed');
  if (artifact.kind !== 'captured') return '';
  const parts = [SYSTEM_FORMAT_LABEL[artifact.format]];
  if (artifact.harness) parts.push(`Harness ${artifact.harness}`);
  parts.push(capturedLabel(artifact.capturedAt, 'captured'));
  return parts.join(' · ');
}

export function deliveryMeta(
  artifact: PromptDeliveryPromptArtifact,
  delivery: PromptRecordDelivery
): string {
  if (artifact.kind !== 'captured') return '';
  return [DELIVERY_KIND_LABEL[delivery.kind], capturedLabel(artifact.capturedAt, 'captured')].join(
    ' · '
  );
}

// fallow-ignore-next-line complexity
export function templateMeta(artifact: PromptTemplateArtifact): string {
  if (artifact.kind !== 'captured' && artifact.kind !== 'no_template') return '';
  const parts = [`${artifact.fromRole} → ${artifact.targetRole}`];
  if (artifact.mode) parts.push(`Mode ${artifact.mode}`);
  if (artifact.teamId) parts.push(`Team ${artifact.teamId}`);
  parts.push(
    capturedLabel(artifact.capturedAt, artifact.kind === 'captured' ? 'captured' : 'observed')
  );
  return parts.join(' · ');
}

export function systemEmptyMessage(artifact: PromptSystemArtifact): string {
  return artifact.kind === 'no_system_prompt'
    ? PROMPT_RECORD_COPY.emptySystemNone
    : PROMPT_RECORD_COPY.emptySystemNotCaptured;
}

export function deliveryEmptyMessage(): string {
  return PROMPT_RECORD_COPY.emptyDelivery;
}

export function templateEmptyMessage(artifact: PromptTemplateArtifact): string {
  if (artifact.kind === 'not_applicable') return PROMPT_RECORD_COPY.emptyTemplateNotApplicable;
  if (artifact.kind === 'no_template') return PROMPT_RECORD_COPY.emptyTemplateNone;
  return PROMPT_RECORD_COPY.emptyTemplateNotCaptured;
}
