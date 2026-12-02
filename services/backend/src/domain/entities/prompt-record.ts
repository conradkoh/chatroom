// fallow-ignore-file unused-export unused-type
/**
 * Prompt record — point-in-time evidence of what an agent was sent for a delivered handoff.
 *
 * Three artifacts are captured per delivered row: the receiving session's Chatroom
 * instructions (`system`), the accepted task-delivery text (`delivery`), and the
 * governing `sender → recipient` handoff template frozen when the handoff was written
 * (`template`). Artifacts live one-per-document in `chatroom_promptSnapshots`, keyed and
 * insert-only; `chatroom_promptDeliveries` holds the small immutable attempt header that
 * proves a delivery happened even when no text was captured.
 *
 * Nothing here re-renders prompt text. Reads resolve stored rows only.
 *
 * @see docs/conventions/domain-models.md
 */

import {
  CHATROOM_ROLE_USER,
  isChatroomUserRole,
  normalizeChatroomRole,
} from '@workspace/shared/domain/chatroom-role';
import { getDocumentSize, v, type Value } from 'convex/values';

import { agentHarnessValidator, type AgentHarness } from './agent';
import type { MessageType } from './message';
import type { Id } from '../../../convex/_generated/dataModel';

// ─── Capture era ─────────────────────────────────────────────────────────────

/**
 * The moment prompt capture began for the product: 2026-12-02T00:00:00Z, the day this
 * feature first shipped. A fixed code constant — not deployment configuration, and not a
 * tuning knob.
 *
 * A message created at or after this instant may carry prompt text in its record; a
 * message created before it never gains text, not even from a later redelivery (prd R5,
 * R6). The value must never move: moving it would reinterpret recorded history instead of
 * describing it.
 */
export const PROMPT_RECORD_CAPTURE_CUTOFF_MS = 1_796_169_600_000;

// ─── Bounds ──────────────────────────────────────────────────────────────────

/** Measured encoded-document ceiling for one artifact. At the ceiling store intact; above it omit the whole artifact. */
export const PROMPT_ARTIFACT_MAX_BYTES = 960 * 1024;
/** Headroom the parent handoff transaction must keep before an optional template capture runs. */
export const PROMPT_RECORD_MIN_HEADROOM_BYTES = 2 * 1024 * 1024;
export const PROMPT_RECORD_MIN_HEADROOM_READS = 8;
export const PROMPT_RECORD_MIN_HEADROOM_WRITES = 2;
/** Most message ids one availability request may carry (dictionary-unique). */
export const PROMPT_RECORD_MAX_AVAILABILITY_IDS = 8;
/** Tolerance for a producer clock running ahead of the deployment clock. */
export const PROMPT_RECORD_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
export const PROMPT_RECORD_MAX_ROLE_LENGTH = 64;
export const PROMPT_RECORD_MAX_KEY_LENGTH = 64;

/** Budget for the optional governing-template render+insert subtransaction. */
export const PROMPT_TEMPLATE_CAPTURE_LIMITS = {
  bytesRead: 1024 * 1024,
  bytesWritten: 1024 * 1024,
  databaseQueries: 8,
  documentsRead: 4,
  documentsWritten: 1,
} as const;

/** Budget for the optional delivery-text subtransaction that must never roll back the header. */
export const PROMPT_DELIVERY_ARTIFACT_LIMITS = {
  bytesRead: 1024 * 1024,
  bytesWritten: 1024 * 1024,
  databaseQueries: 4,
  documentsRead: 2,
  documentsWritten: 1,
} as const;

// ─── Storage validators ──────────────────────────────────────────────────────

export const promptSnapshotKindValidator = v.union(
  v.literal('system'),
  v.literal('delivery'),
  v.literal('template')
);

/**
 * One body union for all three artifact kinds. `text` is a delivery or template body;
 * the three system formats name how the Chatroom instructions reached the provider;
 * `none` is an explicit observed absence, never an empty string.
 */
export const promptSnapshotBodyValidator = v.union(
  v.object({ kind: v.literal('text'), text: v.string() }),
  v.object({ kind: v.literal('dedicated_system'), text: v.string() }),
  v.object({ kind: v.literal('combined_init'), text: v.string() }),
  v.object({ kind: v.literal('inline_system'), text: v.string() }),
  v.object({ kind: v.literal('none') })
);

export const promptSnapshotRowValidator = v.object({
  chatroomId: v.id('chatroom_rooms'),
  kind: promptSnapshotKindValidator,
  key: v.string(),
  role: v.string(),
  capturedAt: v.number(),
  harness: v.optional(agentHarnessValidator),
  fromRole: v.optional(v.string()),
  targetRole: v.optional(v.string()),
  teamId: v.optional(v.string()),
  mode: v.optional(v.union(v.literal('chat'), v.literal('code'))),
  body: promptSnapshotBodyValidator,
});

export type PromptSnapshotBody = typeof promptSnapshotBodyValidator.type;
export type PromptSnapshotKind = typeof promptSnapshotKindValidator.type;
export type PromptSnapshotRow = typeof promptSnapshotRowValidator.type;

/**
 * The only bodies a `system` artifact can carry: the three ways Chatroom instructions
 * reach a provider, plus an explicit observed absence. A delivery `text` body is
 * unrepresentable here, so `writeSystemPrompt` cannot receive one.
 */
export const systemPromptBodyValidator = v.union(
  v.object({ kind: v.literal('dedicated_system'), text: v.string() }),
  v.object({ kind: v.literal('combined_init'), text: v.string() }),
  v.object({ kind: v.literal('inline_system'), text: v.string() }),
  v.object({ kind: v.literal('none') })
);

export type PromptSystemBody = typeof systemPromptBodyValidator.type;

export const promptDeliveryKindValidator = v.union(
  v.literal('native_inject'),
  v.literal('cli_get_next_task')
);
export type PromptDeliveryKind = typeof promptDeliveryKindValidator.type;

export const promptRecordModeValidator = v.union(v.literal('chat'), v.literal('code'));
export type PromptRecordMode = typeof promptRecordModeValidator.type;

// ─── Row builders (writers and tests share these) ─────────────────────────────

export interface SystemSnapshotInput {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  key: string;
  capturedAt: number;
  harness?: AgentHarness | undefined;
  body: PromptSystemBody;
}

export function systemSnapshotRow(input: SystemSnapshotInput): PromptSnapshotRow {
  return {
    chatroomId: input.chatroomId,
    kind: 'system',
    key: input.key,
    role: normalizeChatroomRole(input.role),
    capturedAt: input.capturedAt,
    ...(input.harness !== undefined ? { harness: input.harness } : {}),
    body: input.body,
  };
}

export interface DeliverySnapshotInput {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  key: string;
  capturedAt: number;
  text: string;
}

export function deliverySnapshotRow(input: DeliverySnapshotInput): PromptSnapshotRow {
  return {
    chatroomId: input.chatroomId,
    kind: 'delivery',
    key: input.key,
    role: normalizeChatroomRole(input.role),
    capturedAt: input.capturedAt,
    body: { kind: 'text', text: input.text },
  };
}

export interface TemplateSnapshotInput {
  chatroomId: Id<'chatroom_rooms'>;
  key: string;
  capturedAt: number;
  fromRole: string;
  targetRole: string;
  teamId?: string | undefined;
  mode: PromptRecordMode;
  /** `null` records an explicit "this pair has no template". */
  text: string | null;
}

export function templateSnapshotRow(input: TemplateSnapshotInput): PromptSnapshotRow {
  const targetRole = normalizeChatroomRole(input.targetRole);
  return {
    chatroomId: input.chatroomId,
    kind: 'template',
    key: input.key,
    role: targetRole,
    capturedAt: input.capturedAt,
    fromRole: normalizeChatroomRole(input.fromRole),
    targetRole,
    ...(input.teamId !== undefined ? { teamId: input.teamId } : {}),
    mode: input.mode,
    body: input.text === null ? { kind: 'none' } : { kind: 'text', text: input.text },
  };
}

// ─── Size guard ──────────────────────────────────────────────────────────────

/** Encoded size of the document exactly as Convex will store it. */
export function promptArtifactBytes(row: PromptSnapshotRow): number {
  return getDocumentSize(row as unknown as Record<string, Value>);
}

/** True when the artifact fits the ceiling and may be stored intact. */
export function promptArtifactFits(row: PromptSnapshotRow): boolean {
  return promptArtifactBytes(row) <= PROMPT_ARTIFACT_MAX_BYTES;
}

// ─── Eligibility (prd R1 / P2) ───────────────────────────────────────────────

/**
 * Row shapes whose delivery to an agent can carry prompt evidence:
 * a user `message` (delivery to an agent requires a task link), and an agent
 * `handoff` / `plan` / `grounding` whose target is a team role. `progress`,
 * `notice`, `document`, `new-context`, `join` and user-target rows never qualify.
 */
// fallow-ignore-next-line complexity
export function isPromptRecordEligibleRow(row: {
  type: MessageType | string;
  senderRole: string;
  targetRole?: string | undefined;
}): boolean {
  if (row.type === 'message') return normalizeChatroomRole(row.senderRole) === CHATROOM_ROLE_USER;
  if (row.type === 'handoff' || row.type === 'plan' || row.type === 'grounding') {
    if (row.targetRole === undefined) return false;
    return !isChatroomUserRole(row.targetRole);
  }
  return false;
}

// ─── Input guards ────────────────────────────────────────────────────────────

/** Canonical lowercase role key; rejects empties, spaces and over-long values. */
export function isPromptRecordRole(value: string): boolean {
  if (value.length === 0 || value.length > PROMPT_RECORD_MAX_ROLE_LENGTH) return false;
  return normalizeChatroomRole(value) === value;
}

/** An opaque UUID key (system observation, attempt). */
export function isPromptRecordKey(value: string): boolean {
  if (value.length > PROMPT_RECORD_MAX_KEY_LENGTH) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

/** A finite non-negative integer epoch-ms timestamp that is not implausibly in the future. */
export function isPromptRecordTimestamp(value: number, now: number): boolean {
  if (!Number.isSafeInteger(value) || value < 0) return false;
  return value <= now + PROMPT_RECORD_FUTURE_TOLERANCE_MS;
}

// ─── Read contract (consumed by the webapp package) ───────────────────────────

export interface PromptRecordDeliveryProvenance {
  /** The evidenced receiving role; may differ from the row's historical pair after a reassignment. */
  role: string;
  harness: AgentHarness | null;
  kind: PromptDeliveryKind;
  deliveredAt: number;
}

export type PromptSystemArtifact =
  | { kind: 'not_captured' }
  | { kind: 'no_system_prompt'; capturedAt: number }
  | {
      kind: 'captured';
      capturedAt: number;
      format: 'dedicated_system' | 'combined_init' | 'inline_system';
      harness: AgentHarness | null;
      text: string;
    };

export type PromptDeliveryArtifact =
  { kind: 'not_captured' } | { kind: 'captured'; capturedAt: number; text: string };

export type PromptTemplateArtifact =
  | { kind: 'not_captured' }
  | { kind: 'not_applicable' }
  | {
      kind: 'no_template';
      capturedAt: number;
      fromRole: string;
      targetRole: string;
      mode: PromptRecordMode;
      teamId: string | null;
    }
  | {
      kind: 'captured';
      capturedAt: number;
      fromRole: string;
      targetRole: string;
      mode: PromptRecordMode;
      teamId: string | null;
      text: string;
    };

export type PromptRecordResponse =
  | { kind: 'not_found' }
  | { kind: 'not_delivered'; messageCreatedAt: number }
  | { kind: 'not_captured'; messageCreatedAt: number; delivery: PromptRecordDeliveryProvenance }
  | {
      kind: 'record';
      messageCreatedAt: number;
      delivery: PromptRecordDeliveryProvenance;
      systemPrompt: PromptSystemArtifact;
      deliveryPrompt: PromptDeliveryArtifact;
      handoffTemplate: PromptTemplateArtifact;
    };

/** Additive hint on `messages.getTaskDeliveryPrompt`; absent when the source is not a concrete same-room message. */
export interface PromptRecordDeliveryHint {
  messageId: Id<'chatroom_messages'>;
  /** False when capture is disabled or this message predates the activation cutoff: confirm metadata only. */
  includeText: boolean;
}

export type PromptWriteOutcome = { status: 'stored' | 'duplicate' | 'skipped' };
