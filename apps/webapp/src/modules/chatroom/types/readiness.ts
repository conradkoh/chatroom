/**
 * Shared types for agent presence and team readiness.
 * Single source of truth — imported by AgentPanel, ChatroomDashboard, etc.
 */

// ─── Participant Info (flat — presence-based, no FSM status) ──────────────────

/**
 * Participant info from the backend readiness query.
 * Presence is projected from the role-status read model. lastSeenAction is
 * retained for compatibility but is no longer populated for UI lifecycle data.
 */
export interface ParticipantInfo {
  role: string;
  lastSeenAt?: number | null;
  lastSeenAction?: string | null;
}

/**
 * Team lifecycle data from the backend.
 * Raw state only — all status derivation (online/offline, ready, etc.) is done on the frontend.
 */
export interface TeamLifecycle {
  teamId: string;
  teamName: string;
  expectedRoles: string[];
  participants: ParticipantInfo[];
  /** Whether the chatroom has been used (has user messages). Undefined while the status read is pending. */
  hasHistory: boolean | undefined;
}
