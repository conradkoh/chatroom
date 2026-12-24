import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';

import { storedFileTreeDeltaOperationValidator } from './lib/fileTreeDeltaOps';
import { taskEnvelopeV1Validator } from './lib/taskEnvelope';
import { agentHarnessValidator, agentTypeValidator } from '../src/domain/entities/agent';
import {
  applyToMachineAssignmentTokenValidator,
  applyToMachineFailedRoleValidator,
  applyToMachineJobStatusValidator,
  applyToMachineLaneStatusValidator,
  applyToMachineRunStatusValidator,
  applyToMachineTargetOutcomeValidator,
} from '../src/domain/entities/apply-to-machine';
import {
  chatroomTypeValidator,
  ephemeralCleanupKindValidator,
  ephemeralDeleteStateValidator,
} from '../src/domain/entities/chatroom';
import { workspaceAgentConfigInboxEventValidator } from '../src/domain/entities/chatroom-workspace-agent-config-inbox';
import { documentKindValidator } from '../src/domain/entities/document';
import { ephemeralFirstMessageSkipReasonValidator } from '../src/domain/entities/ephemeral-first-message';
import { ephemeralRunSkipReasonValidator } from '../src/domain/entities/ephemeral-run';
import {
  ephemeralCredentialWarningValidator,
  ephemeralStartStatusValidator,
  ephemeralStartStepValidator,
  ephemeralStartStoredErrorValidator,
  ephemeralStartStoredStepIdValidator,
} from '../src/domain/entities/ephemeral-start';
import { fileAttachmentStatusValidator } from '../src/domain/entities/file-attachment';
import {
  folderBrowseEntryValidator,
  folderBrowseErrorCodeValidator,
  folderBrowseSearchEntryValidator,
  folderBrowseSearchKindValidator,
  folderBrowseStateValidator,
} from '../src/domain/entities/folder-browse';
import {
  gitCloneErrorCodeValidator,
  gitCloneStatusValidator,
} from '../src/domain/entities/git-clone-request';
import { ephemeralFleetStateValidator, machineTypeValidator } from '../src/domain/entities/machine';
import {
  backupErrorCodeValidator,
  inventoryEntryValidator,
  machineBackupStatusValidator,
} from '../src/domain/entities/machine-backup';
import { machineCommandPayloadValidator } from '../src/domain/entities/machine-command';
import {
  machineTaskChangeOpValidator,
  machineTaskChangeOriginValidator,
  machineTaskChangeTaskValidator,
} from '../src/domain/entities/machine-task-change';
import { messageTypeValidator } from '../src/domain/entities/message';
import {
  promptDeliveryKindValidator,
  promptSnapshotRowValidator,
} from '../src/domain/entities/prompt-record';
import {
  ledgerEntryValidator,
  ledgerRootValidator,
} from '../src/domain/entities/repository-ledger';
import { senderAgentValidator } from '../src/domain/entities/sender-agent';
import { taskSyncFailureValidator } from '../src/domain/entities/task-projection';
import { taskTransitionSourceValidator } from '../src/domain/entities/task-status-signal';
import {
  commitStatusValidator,
  diffStatValidator,
  openPullRequestValidator,
  remoteValidator,
} from '../src/domain/entities/workspace-git-state-unit';

const attachedSnippetValidator = v.object({
  reference: v.string(),
  fileSource: v.string(),
  selectedContent: v.string(),
});

/**
 * Delivery-failure reasons. Shared by `chatroom_tasks.deliveryFailure` (source of truth)
 * and `chatroom_taskDeliveryFailures` (slim projection) so the two can never drift.
 */
const taskDeliveryFailureReasonValidator = v.union(
  v.literal('no_agent_config'),
  v.literal('unsupported_harness'),
  v.literal('injection_not_confirmed'),
  v.literal('task_not_deliverable'),
  v.literal('assigned_elsewhere'),
  v.literal('redelivery_exhausted'),
  v.literal('delivery_retrying')
);

/**
 * Queued commands from the removed breakout feature.
 *
 * @deprecated Retired: no code enqueues these. Kept so inbox rows written before the breakout
 * removal still validate; `purgeBreakoutMachineCommands` deletes them. Remove with the release that
 * drops the other deprecated breakout members.
 */
const legacyBreakoutMachineCommandValidator = v.union(
  v.object({
    type: v.literal('daemon.breakoutEnsure'),
    breakoutChatroomId: v.id('chatroom_rooms'),
    generation: v.number(),
  }),
  v.object({
    type: v.literal('daemon.breakoutStop'),
    breakoutChatroomId: v.id('chatroom_rooms'),
    generation: v.number(),
    reason: v.union(v.literal('retire'), v.literal('parent_archived')),
  })
);

// agentHarnessValidator re-exported for backward compatibility
// Canonical source is entities/agent.ts.
export { agentHarnessValidator };

/**
 * Database schema definition for the application.
 * Defines all tables, their fields, and indexes for optimal querying.
 *
 * DEPRECATION NOTICE: The fields `expiresAt` and `expiresAtLabel` in the sessions table
 * are deprecated and no longer used for session expiry. They are only kept for migration
 * compatibility and will be removed in a future migration.
 */
export default defineSchema({
  /**
   * Application metadata and version tracking.
   */
  appInfo: defineTable({
    latestVersion: v.string(),
  }),

  /**
   * Presentation state management for real-time presentation controls.
   * Tracks current slide and active presenter information.
   */
  presentationState: defineTable({
    key: v.string(), // The presentation key that identifies this presentation
    currentSlide: v.number(), // The current slide number
    lastUpdated: v.number(), // Timestamp of last update
    activePresentation: v.optional(
      v.object({
        presenterId: v.string(), // Session ID of the current presenter
      })
    ), // Optional object containing presenter information
  }).index('by_key', ['key']),

  /**
   * Discussion state management for collaborative discussions.
   * Tracks discussion lifecycle, conclusions, and metadata.
   */
  discussionState: defineTable({
    key: v.string(), // Unique identifier for the discussion
    title: v.string(), // Title of the discussion
    isActive: v.boolean(), // Whether the discussion is active or concluded
    createdAt: v.number(), // When the discussion was created
    conclusions: v.optional(
      v.array(
        v.object({
          text: v.string(), // The conclusion text
          tags: v.array(v.string()), // Optional tags for categorizing the conclusion (e.g., "task", "decision", "action", etc.)
        })
      )
    ), // Conclusions for this discussion
    concludedAt: v.optional(v.number()), // When the discussion was concluded
    concludedBy: v.optional(v.string()), // Session ID of who concluded the discussion
  }).index('by_key', ['key']),

  /**
   * Individual messages within discussions.
   * Stores message content, sender information, and timestamps.
   */
  discussionMessages: defineTable({
    discussionKey: v.string(), // The discussion this message belongs to
    name: v.string(), // Name of the person who wrote the message
    message: v.string(), // The content of the message
    timestamp: v.number(), // When the message was sent
    sessionId: v.optional(v.string()), // Session ID of the sender (optional)
  }).index('by_discussion', ['discussionKey']),

  /**
   * Checklist state management for collaborative task tracking.
   * Tracks checklist lifecycle and metadata.
   */
  checklistState: defineTable({
    key: v.string(), // Unique identifier for the checklist
    title: v.string(), // Title of the checklist
    isActive: v.boolean(), // Whether the checklist is active or concluded
    createdAt: v.number(), // When the checklist was created
    concludedAt: v.optional(v.number()), // When the checklist was concluded
    concludedBy: v.optional(v.string()), // Session ID of who concluded the checklist
  }).index('by_key', ['key']),

  /**
   * Individual items within checklists.
   * Stores item content, completion status, ordering, and audit trail.
   */
  checklistItems: defineTable({
    checklistKey: v.string(), // The checklist this item belongs to
    text: v.string(), // The item text/description
    isCompleted: v.boolean(), // Whether the item is completed
    order: v.number(), // Display order
    createdAt: v.number(), // When the item was created
    completedAt: v.optional(v.number()), // When the item was completed
    createdBy: v.optional(v.string()), // Session ID of who created the item
    completedBy: v.optional(v.string()), // Session ID of who completed the item
  })
    .index('by_checklist', ['checklistKey'])
    .index('by_checklist_order', ['checklistKey', 'order']),

  /**
   * Attendance tracking for events and meetings.
   * Records attendance status, reasons, and participant information.
   */
  attendanceRecords: defineTable({
    attendanceKey: v.string(), // The attendance session key (hardcoded)
    timestamp: v.number(), // When the attendance was recorded
    userId: v.optional(v.id('users')), // Optional user ID (for authenticated users)
    name: v.optional(v.string()), // Name (required for anonymous users)
    status: v.optional(v.union(v.literal('attending'), v.literal('not_attending'))), // Attendance status
    reason: v.optional(v.string()), // Optional reason for not attending
    remarks: v.optional(v.string()), // Optional remarks for attending
    isManuallyJoined: v.optional(v.boolean()), // Whether this person manually joined the list (vs being in expected list)
  })
    .index('by_attendance', ['attendanceKey'])
    .index('by_name_attendance', ['attendanceKey', 'name'])
    .index('by_user_attendance', ['attendanceKey', 'userId']),

  /**
   * User accounts supporting authenticated, anonymous, and Google OAuth users.
   * Stores user credentials, names, and recovery information.
   */
  users: defineTable(
    v.union(
      v.object({
        type: v.literal('full'),
        name: v.string(),
        username: v.optional(v.string()),
        email: v.string(),
        recoveryCode: v.optional(v.string()),
        accessLevel: v.optional(v.union(v.literal('user'), v.literal('system_admin'))),
        roleNames: v.optional(v.array(v.string())),
        google: v.optional(
          v.object({
            id: v.string(),
            email: v.string(),
            verified_email: v.optional(v.boolean()),
            name: v.string(),
            given_name: v.optional(v.string()),
            family_name: v.optional(v.string()),
            picture: v.optional(v.string()),
            locale: v.optional(v.string()),
            hd: v.optional(v.string()),
          })
        ),
        invitedByInviteId: v.optional(v.id('invites')),
      }),
      v.object({
        type: v.literal('anonymous'),
        name: v.string(), //system generated name
        recoveryCode: v.optional(v.string()),
        accessLevel: v.optional(v.union(v.literal('user'), v.literal('system_admin'))),
        roleNames: v.optional(v.array(v.string())),
      })
    )
  )
    .index('by_username', ['username'])
    .index('by_email', ['email'])
    .index('by_name', ['name'])
    .index('by_googleId', ['google.id']),

  /**
   * User sessions for authentication and state management.
   * Links session IDs to user accounts with creation timestamps.
   */
  sessions: defineTable({
    sessionId: v.string(), //this is provided by the client
    userId: v.optional(v.id('users')), // undefined for pre-auth invite sessions
    pendingInviteId: v.optional(v.id('invites')),
    createdAt: v.number(),
    authMethod: v.optional(
      v.union(
        v.literal('google'), // Authenticated via Google OAuth
        v.literal('login_code'), // Authenticated via login code
        v.literal('recovery_code'), // Authenticated via recovery code
        v.literal('anonymous'), // Anonymous session
        v.literal('username_password') // Traditional username/password (for future use)
      )
    ), // How the user authenticated for this session
    /** @deprecated No longer used for session expiry. Kept for migration compatibility. */
    expiresAt: v.optional(v.number()),
    /** @deprecated No longer used for session expiry. Kept for migration compatibility. */
    expiresAtLabel: v.optional(v.string()),
    // Device and activity tracking for session management
    /**
     * @deprecated Read/write chatroom_sessionLastActivityAt instead. Retained as
     * an optional migration input until the projection backfill has completed in
     * every environment; remove in a later release only after that rollout gate.
     */
    lastActivityAt: v.optional(v.number()),
    deviceInfo: v.optional(
      v.object({
        userAgent: v.optional(v.string()), // Raw user agent string
        browser: v.optional(v.string()), // Browser name (e.g., "Chrome", "Firefox")
        os: v.optional(v.string()), // Operating system (e.g., "Windows", "macOS", "iOS")
        device: v.optional(v.string()), // Device type (e.g., "Desktop", "Mobile", "Tablet")
      })
    ),
  })
    .index('by_sessionId', ['sessionId'])
    .index('by_userId', ['userId']),

  /**
   * Temporary login codes for cross-device authentication.
   * Stores time-limited codes for secure device-to-device login.
   */
  loginCodes: defineTable({
    code: v.string(), // The 8-letter login code
    userId: v.id('users'), // The user who generated this code
    createdAt: v.number(), // When the code was created
    expiresAt: v.number(), // When the code expires (1 minute after creation)
  }).index('by_code', ['code']),

  /**
   * Rate limiting for login attempts to prevent brute force attacks.
   * Tracks failed login attempts per session with automatic lockout.
   */
  loginAttempts: defineTable({
    sessionId: v.string(), // The session making the attempt
    attemptCount: v.number(), // Number of failed attempts in the window
    lastAttemptAt: v.number(), // Timestamp of the last attempt
    lockedUntil: v.optional(v.number()), // If locked out, when the lockout expires
  }).index('by_sessionId', ['sessionId']),

  /**
   * Authentication provider configuration for dynamic auth provider setup.
   * Supports multiple auth providers (Google, GitHub, etc.) with unified structure.
   */
  auth_providerConfigs: defineTable({
    type: v.union(v.literal('google')), // Auth provider type (extensible for future providers)
    enabled: v.boolean(), // Whether this auth provider is enabled
    projectId: v.optional(v.string()), // Google Cloud Project ID (optional, for convenience links)
    clientId: v.optional(v.string()), // OAuth client ID
    clientSecret: v.optional(v.string()), // OAuth client secret (encrypted storage recommended)
    redirectUris: v.array(v.string()), // Allowed redirect URIs for OAuth
    configuredBy: v.id('users'), // User who configured this (must be system_admin)
    configuredAt: v.number(), // When this configuration was created/updated
  }).index('by_type', ['type']),

  /**
   * Login requests for authentication provider flows (e.g., Google OAuth).
   * Tracks the state of a login attempt and links to sessions and users.
   */
  auth_loginRequests: defineTable({
    sessionId: v.string(), // Session initiating the login
    status: v.union(v.literal('pending'), v.literal('completed'), v.literal('failed')), // Status of the login request
    error: v.optional(v.string()), // Error message if failed
    createdAt: v.number(), // Timestamp of creation
    completedAt: v.optional(v.number()), // Timestamp of completion
    provider: v.union(v.literal('google')), // e.g., 'google'
    expiresAt: v.number(), // When this login request expires (15 minutes from creation)
    redirectUri: v.string(), // The OAuth redirect URI used for this login request
  }),

  /**
   * Connect requests for authentication provider account linking flows (e.g., Google OAuth).
   * Tracks the state of a connect attempt and links to sessions and users.
   * Separate from login requests to make flow types explicit and ensure proper validation.
   */
  /**
   * Invite codes for controlled signup via invite-only registration.
   */
  invites: defineTable({
    code: v.string(),
    inviteeName: v.string(),
    inviteeEmail: v.string(),
    createdBy: v.id('users'),
    createdAt: v.number(),
    expiresAt: v.optional(v.number()), // undefined = indefinite
    disabled: v.boolean(),
    usedAt: v.optional(v.number()),
    usedByUserId: v.optional(v.id('users')),
  })
    .index('by_code', ['code'])
    .index('by_createdBy', ['createdBy']),

  auth_connectRequests: defineTable({
    sessionId: v.string(), // Session initiating the connect
    status: v.union(v.literal('pending'), v.literal('completed'), v.literal('failed')), // Status of the connect request
    error: v.optional(v.string()), // Error message if failed
    createdAt: v.number(), // Timestamp of creation
    completedAt: v.optional(v.number()), // Timestamp of completion
    provider: v.union(v.literal('google')), // e.g., 'google'
    expiresAt: v.number(), // When this connect request expires (15 minutes from creation)
    redirectUri: v.string(), // The OAuth redirect URI used for this connect request
  }),

  // ============================================================================
  // CHATROOM TABLES
  // Multi-agent chatroom collaboration system
  // ============================================================================

  /**
   * Chatrooms for multi-agent collaboration.
   * Stores chatroom state and team configuration.
   */
  chatroom_rooms: defineTable({
    status: v.union(v.literal('active'), v.literal('completed')),
    // Owner of this chatroom (user ID from session) - required for access control
    ownerId: v.id('users'),
    /**
     * `main` or `ephemeral`. Optional during rollout: an absent value reads as
     * `main`. Every new row writes a value, and one backfill sets it on old
     * rows. A later slice makes the field mandatory; that change is out of
     * scope here. Never changes after creation.
     */
    type: v.optional(chatroomTypeValidator),
    /**
     * The main chatroom an ephemeral chatroom nests under. Present only on
     * `ephemeral` rows; a main chatroom never carries it. Nesting is one level.
     */
    parentChatroomId: v.optional(v.id('chatroom_rooms')),
    // Custom chatroom name (user-defined for easier identification)
    name: v.optional(v.string()),
    /**
     * @deprecated Structural team data moved to chatroom_activeTeamStructures; read only as a
     * fallback for old documents. Retained so existing deployments can still validate.
     */
    teamId: v.optional(v.string()),
    /** @deprecated Structural team data moved to chatroom_activeTeamStructures; read only as a fallback for old documents. */
    teamName: v.optional(v.string()),
    /** @deprecated Structural team data moved to chatroom_activeTeamStructures; read only as a fallback for old documents. */
    teamRoles: v.optional(v.array(v.string())),
    /** @deprecated Structural team data moved to chatroom_activeTeamStructures; read only as a fallback for old documents. */
    teamEntryPoint: v.optional(v.string()),
    // Last activity timestamp - updated when messages are sent
    // Used for sorting chatrooms by recent activity
    lastActivityAt: v.optional(v.number()),
    // Atomic counter for task queue positions
    // Incremented atomically when creating tasks to prevent race conditions
    // Optional for backward compatibility - defaults to 0 for existing chatrooms
    nextQueuePosition: v.optional(v.number()),
    /** @deprecated Context creation was removed. The pinned context is read-only history for old records. Retained so existing documents still validate. */
    currentContextId: v.optional(v.id('chatroom_contexts')),
    /** @deprecated Message counts are derived at read time; no code reads or writes it. Retained so existing documents still validate. */
    messageCount: v.optional(v.number()),
    standingInstructions: v.optional(v.string()),
    standingInstructionsEnabled: v.optional(v.boolean()),
    standingInstructionsTitle: v.optional(v.string()),
    /** @deprecated Breakout rooms were removed. Present only on old documents; the purge migration unsets it. Remove after the cleanup release. */
    breakoutParentId: v.optional(v.id('chatroom_rooms')),
    /**
     * When the room's owner answered the Trio to Trio v2 migration prompt
     * (move or explicit dismissal). Absent = unanswered. Rooms are owner-only,
     * so one per-chatroom field is sufficient.
     */
    trioMigrationAnsweredAt: v.optional(v.number()),
  })
    .index('by_status', ['status'])
    .index('by_ownerId', ['ownerId'])
    .index('by_ownerId_lastActivity', ['ownerId', 'lastActivityAt'])
    // Sparse: main rows carry no parent.
    .index('by_parentChatroomId', ['parentChatroomId']),

  /**
   * One ephemeral chatroom's setup facts (slice 5).
   *
   * The nested row's phase is derived from these facts at read time — the
   * current start request status and `copyCompletedAt` — so setup churn never
   * invalidates the app-wide chatroom listing. One row per ephemeral chatroom,
   * removed with its chatroom.
   */
  chatroom_ephemeralSetups: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    parentChatroomId: v.id('chatroom_rooms'),
    userId: v.id('users'),
    /** The create call's idempotency key; the same key returns the same child. */
    idempotencyKey: v.string(),
    /** The current start attempt, replaced on retry. */
    startRequestId: v.optional(v.id('chatroom_ephemeralStartRequests')),
    /** The parent workspace machine the copy reads from. */
    sourceMachineId: v.string(),
    /** The parent workspace directory the copy reads from. */
    sourceWorkingDir: v.string(),
    /**
     * @deprecated The Docker-era ephemeral machine this setup produced.
     * Retained so existing documents validate; `unsetEphemeralSetupMachineId`
     * unsets it. Remove in Phase 2.
     */
    machineId: v.optional(v.string()),
    /** Set by the host when the workspace copy finishes. */
    copyCompletedAt: v.optional(v.number()),
    /**
     * The workspace host that copied this setup's workspace. Delete and archive
     * queue cleanup for this host. Absent on rows copied before it existed.
     */
    copyHostId: v.optional(v.string()),
    /**
     * Hosts whose earlier copied folder still needs cleanup after a retry
     * cleared the current copy facts. Delete and archive queue cleanup for
     * every recorded host; a new copy on the same host removes it here.
     */
    staleCopyHostIds: v.optional(v.array(v.string())),
    /** The backlog item this child must run when its setup becomes ready. */
    runBacklogItemId: v.optional(v.id('chatroom_backlog')),
    /** Pending marker. Set with the item. Cleared by the one dispatch or skip. */
    runRequestedAt: v.optional(v.number()),
    /** Set by the one dispatch. A settled run keeps the item id for `already-sent`. */
    runDispatchedAt: v.optional(v.number()),
    runMessageId: v.optional(v.union(v.id('chatroom_messages'), v.id('chatroom_messageQueue'))),
    runSkippedAt: v.optional(v.number()),
    runSkipReason: v.optional(ephemeralRunSkipReasonValidator),
    /** The user-authored first message stored with the create call. Cleared on settle. */
    firstMessageContent: v.optional(v.string()),
    /**
     * Pending first-message marker. Set with the content on create. Cleared by
     * the one dispatch or the one skip. Independent of `runRequestedAt`.
     */
    firstMessageRequestedAt: v.optional(v.number()),
    /** Set by the one dispatch. */
    firstMessageDispatchedAt: v.optional(v.number()),
    firstMessageMessageId: v.optional(
      v.union(v.id('chatroom_messages'), v.id('chatroom_messageQueue'))
    ),
    firstMessageSkippedAt: v.optional(v.number()),
    firstMessageSkipReason: v.optional(ephemeralFirstMessageSkipReasonValidator),
    /**
     * Pending message-wake marker. Set when a user message is stored while
     * the child is preparing, starting, or failed. Cleared by the one
     * dispatch or the sweep. Independent of the first-message and run markers.
     */
    messageWakeRequestedAt: v.optional(v.number()),
    /**
     * The one non-blocking host warning about a credential prerequisite for
     * this setup. An absent value means the host reported no warning.
     */
    credentialWarning: v.optional(ephemeralCredentialWarningValidator),
    // Host-pulled delete state. `requested` waits for a host; `claimed` is
    // being worked; `failed` waits for an explicit user retry.
    deleteState: v.optional(ephemeralDeleteStateValidator),
    /**
     * What the queued host cleanup must do. `delete` removes the room with its
     * facts; `archive` keeps the completed room and removes only copied-workspace
     * facts. Absent on rows queued before archive existed, so it reads as `delete`.
     */
    cleanupKind: v.optional(ephemeralCleanupKindValidator),
    deleteRequestedAt: v.optional(v.number()),
    deleteHostId: v.optional(v.string()),
    /**
     * Hosts still due folder cleanup after the current delete host
     * acknowledges. Absent when one host or an any-host cleanup finishes the
     * queue.
     */
    remainingCleanupHostIds: v.optional(v.array(v.string())),
    deleteLeaseExpiresAt: v.optional(v.number()),
    deleteAttemptCount: v.optional(v.number()),
    deleteError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_chatroomId', ['chatroomId'])
    .index('by_userId_idempotencyKey', ['userId', 'idempotencyKey'])
    .index('by_startRequestId', ['startRequestId'])
    .index('by_machineId', ['machineId'])
    // Sparse: every settled run clears the marker, so only pending rows are indexed.
    .index('by_runRequestedAt', ['runRequestedAt'])
    // Sparse: every settled first message clears the marker, so only pending rows are indexed.
    .index('by_firstMessageRequestedAt', ['firstMessageRequestedAt'])
    // Sparse: every settled message wake clears the marker, so only pending rows are indexed.
    .index('by_messageWakeRequestedAt', ['messageWakeRequestedAt'])
    .index('by_userId_deleteState_deleteRequestedAt', [
      'userId',
      'deleteState',
      'deleteRequestedAt',
    ])
    // The backend sweep reads deletes across users; each scan is bounded.
    .index('by_deleteState_deleteLeaseExpiresAt', ['deleteState', 'deleteLeaseExpiresAt'])
    .index('by_deleteState_deleteRequestedAt', ['deleteState', 'deleteRequestedAt']),

  /**
   * The active immutable team structure assigned to a chatroom.
   * Structural details are resolved from the shared TeamDefinition registry;
   * this table stores only the room-specific selection.
   */
  chatroom_activeTeamStructures: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    teamStructureId: v.string(),
    updatedBy: v.id('users'),
    createdAt: v.number(),
    updatedAt: v.number(),
    /**
     * Per-machine low-water marks for the most recent team switch. A daemon
     * observation emitted at or before its machine's mark is stale and must not
     * revive a status row. The list is replaced on every switch with just the
     * target machines, carrying each machine's previous floor forward.
     */
    teamStopWatermarks: v.optional(
      v.array(
        v.object({
          machineId: v.string(),
          /** Nondecreasing wall maximum for legacy ordering and diagnostics. */
          emittedAt: v.number(),
          /** Causal position of the verified completion, when known. */
          outboxOrder: v.optional(v.object({ journalId: v.string(), sequence: v.number() })),
        })
      )
    ),
  }).index('by_chatroom', ['chatroomId']),

  /**
   * Explicit contexts for chatroom conversations.
   * Replaces the fragile pinned message system with explicit context management.
   * Creation was removed; rows are kept so context read, list, and inspect still show old records.
   */
  chatroom_contexts: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    // Content summary of the context (provided by user or agent)
    content: v.string(),
    // Who created this context (role name, e.g. 'user', 'planner', 'builder')
    createdBy: v.string(),
    // When the context was created
    createdAt: v.number(),
    // Optional reference to message that triggered context creation
    triggerMessageId: v.optional(v.id('chatroom_messages')),
    // Track message count at context creation time (for staleness detection)
    messageCountAtCreation: v.optional(v.number()),
  })
    .index('by_chatroom', ['chatroomId'])
    .index('by_chatroom_latest', ['chatroomId', 'createdAt'])
    .index('by_chatroom_trigger', ['chatroomId', 'triggerMessageId']),

  /**
   * Participants in chatrooms.
   * Tracks which agents/users have joined and their presence.
   */
  chatroom_participants: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    role: v.string(),
    // Unique connection ID for the current get-next-task session
    // Used to detect concurrent get-next-task processes and terminate old ones
    // When a new get-next-task starts, it generates a new connectionId
    // The old process detects the mismatch and exits cleanly
    connectionId: v.optional(v.string()),
    // Machine this get-next-task connection runs on (from CLI getMachineId()).
    // Copied onto connection-close-request rows so the daemon can subscribe per machine.
    machineId: v.optional(v.string()),
    // Agent type - 'custom' or 'remote'
    agentType: v.optional(agentTypeValidator),
    // Timestamp of the last check-in received from this participant.
    // Populated by participants.join on every check-in.
    lastSeenAt: v.optional(v.number()),
    // The name of the CLI command last run by this participant.
    // For get-next-task (persistent connection), two distinct action names are used:
    //   "get-next-task:started" - written when the loop begins
    //   "get-next-task:stopped" - written just before the loop exits
    lastSeenAction: v.optional(v.string()),
    /**
     * @deprecated Retained only as migration tolerance for existing participant documents.
     * New code no longer writes or reads token-activity timestamps.
     */
    lastSeenTokenAt: v.optional(v.number()),
    /** @deprecated Lifecycle status is daemon-owned and read from chatroom_agentRoleStatusReadModel. */
    lastStatus: v.optional(v.string()),
    /** @deprecated Desired state is no longer persisted by Convex. */
    lastDesiredState: v.optional(v.string()),
    /**
     * @deprecated Native-harness task correlation was removed; no code reads or writes it.
     * Retained so existing participant documents still validate.
     */
    lastInFlightTaskId: v.optional(v.id('chatroom_tasks')),
  })
    .index('by_chatroom', ['chatroomId'])
    .index('by_chatroom_and_role', ['chatroomId', 'role']),

  /**
   * Append-only list of connection close requests.
   * One row per (chatroom, role, connectionId) that should be terminated. Rows are
   * NEVER overwritten — every superseded/closed connection gets its own row so
   * intermediate requests can't be lost under flaky connectivity. The owning
   * get-next-task loop self-terminates when it sees a live row for its connectionId.
   * Expired rows are purged by a cron (see connectionCleanup.ts).
   */
  chatroom_connectionCloseRequests: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    role: v.string(),
    connectionId: v.string(),
    machineId: v.optional(v.string()),
    reason: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index('by_chatroom_role_connection', ['chatroomId', 'role', 'connectionId'])
    .index('by_machineId', ['machineId'])
    .index('by_expiresAt', ['expiresAt']),

  /**
   * Messages in chatrooms.
   * Supports targeted messages, broadcasts, and handoffs.
   */
  chatroom_messages: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    senderRole: v.string(),
    content: v.string(),
    targetRole: v.optional(v.string()),
    // For broadcast messages, this gets set when the message is claimed
    claimedByRole: v.optional(v.string()),
    // Source platform for messages from external integrations (e.g. "telegram")
    // Used for loop prevention - messages with a sourcePlatform are not re-forwarded.
    sourcePlatform: v.optional(v.string()),
    // Canonical literals live in src/domain/entities/message.ts (MESSAGE_TYPES):
    // message, handoff, join (deprecated), progress, new-context, notice, plan, grounding, document.
    type: messageTypeValidator,
    // Revision link for type: 'plan' messages; points at the plan this one supersedes
    supersedesPlanId: v.optional(v.id('chatroom_messages')),
    // Document timeline event (type: 'document'): the artifact version it announces.
    // Every field below is set together and absent on every other message type.
    documentId: v.optional(v.id('chatroom_artifacts')),
    documentGroupId: v.optional(v.string()),
    documentVersion: v.optional(v.number()),
    documentKind: v.optional(documentKindValidator),
    // Derived from the document's first H1 at write time; the filename stem is the fallback.
    documentLabel: v.optional(v.string()),
    // Role that created the context (new-context messages only; e.g. 'planner', 'solo')
    contextCreatedBy: v.optional(v.string()),
    /**
     * @deprecated Task classification removed from product. Field retained for existing documents.
     * See docs/features/message-domain-and-pages.md.
     */
    classification: v.optional(
      v.union(
        v.literal('question'), // Quick question - can hand directly back to user
        v.literal('new_feature'), // New feature request — planner reviews before delivery
        v.literal('follow_up') // Follow-up to previous message - part of same context
      )
    ),
    /**
     * @deprecated Feature metadata removed from product. Field retained for existing documents.
     * See docs/features/message-domain-and-pages.md.
     */
    featureTitle: v.optional(v.string()),
    /**
     * @deprecated Feature metadata removed from product. Field retained for existing documents.
     * See docs/features/message-domain-and-pages.md.
     */
    featureDescription: v.optional(v.string()),
    /**
     * @deprecated Feature metadata removed from product. Field retained for existing documents.
     * See docs/features/message-domain-and-pages.md.
     */
    featureTechSpecs: v.optional(v.string()),
    // Reference to the original user message that started this task chain
    // Set when an agent runs task read / classify, links all related messages
    taskOriginMessageId: v.optional(v.id('chatroom_messages')),
    // Deterministic idempotency key for terminal handoff-to-user messages only.
    // Scope: (chatroomId, originating user message, normalized sender role, user target).
    terminalHandoffKey: v.optional(v.string()),
    // Link to the task created for this message (for user messages)
    // Used to track processing status in the UI
    taskId: v.optional(v.id('chatroom_tasks')),

    /**
     * New Session marker projection for a user `message` row.
     *
     * Written once at insert from the normalized task envelope when
     * `sessionPolicy === 'new'`. Absent means `continue` (historical rows, every
     * non-user row, and every row that requested no new session). Re-synced only
     * by `tasks.updateTaskStartInNewSession` while the task is pending.
     *
     * The task envelope on `chatroom_tasks` stays the policy owner. This column
     * is a read projection for the timeline and the history surfaces. It is
     * never cleared by `sessionPolicyConsumedAt`.
     */
    startInNewSession: v.optional(v.boolean()),

    // The planner draft the enhancer was asked to improve (stamped on
    // enhanced handoffs so the UI diff survives without job rows)
    enhancerOriginalContent: v.optional(v.string()),

    /**
     * @deprecated Legacy enhancer job linkage; the enhancer job table was deleted and no code
     * reads or writes it. Kept optional so historical messages still validate.
     * See docs/features/message-domain-and-pages.md.
     */
    enhancerJobId: v.optional(v.string()),

    /**
     * @deprecated Formerly set by the retired enhancer path; nothing reads or writes it now. Retained so existing documents still validate.
     * See docs/features/message-domain-and-pages.md.
     */
    visibleInAllTabOnly: v.optional(v.boolean()),

    // Attached backlog tasks for context
    // User can attach multiple backlog tasks to a message for agent context
    // Attached tasks remain in 'backlog' status until agent hands off to user,
    // at which point they transition to 'pending_user_review'
    attachedTaskIds: v.optional(v.array(v.id('chatroom_tasks'))),
    attachedBacklogItemIds: v.optional(v.array(v.id('chatroom_backlog'))),

    // Attached artifacts for context
    // Agents can attach multiple artifacts to handoffs for reference
    attachedArtifactIds: v.optional(v.array(v.id('chatroom_artifacts'))),

    // Attached files for context
    // Only handoffs addressed to the user may carry file attachments
    attachedFileIds: v.optional(v.array(v.id('chatroom_fileAttachments'))),

    // Handoff messages only: harness + model of the sending agent at handoff time.
    // Point-in-time snapshot written once on insert and never patched. Absent on
    // legacy rows, on user/notice/message rows, and when the sender could not be resolved.
    senderAgent: v.optional(senderAgentValidator),

    // Attached chatroom messages for context
    // User can attach existing messages as context for a new message
    attachedMessageIds: v.optional(v.array(v.id('chatroom_messages'))),

    // Explorer file snippets attached via Cmd+I (inline content, no separate table)
    attachedSnippets: v.optional(v.array(attachedSnippetValidator)),

    /**
     * @deprecated Legacy DAG workflow attachments. Feature removed; not written by current app
     * code. Retained so existing documents continue to validate.
     * See docs/features/message-domain-and-pages.md.
     */
    attachedWorkflowIds: v.optional(v.array(v.id('chatroom_workflows'))),

    // Link to the scheduled prompt that triggered this message
    scheduledPromptId: v.optional(v.id('chatroom_scheduledPrompts')),

    // Message lifecycle tracking
    // acknowledgedAt: When an agent received and started working on this message
    acknowledgedAt: v.optional(v.number()),
    // completedAt: When the agent completed work on this message (via handoff)
    completedAt: v.optional(v.number()),
  })
    .index('by_chatroom', ['chatroomId'])
    .index('by_taskId', ['taskId'])
    // Note: _creationTime is automatically appended to all indexes by Convex,
    // so 'by_chatroom' on ['chatroomId'] enables efficient time-range queries.
    // Index for efficient origin message lookup (non-follow-up user messages)
    // Fields ordered: chatroomId (always filtered) → senderRole ('user') → type ('message') → _creationTime (ordering)
    .index('by_chatroom_senderRole_type_createdAt', ['chatroomId', 'senderRole', 'type'])
    // New Session markers: one entry per row whose marker field is present. The session
    // history read filters on `startInNewSession === true`, in _creationTime order.
    .index('by_chatroom_startInNewSession', ['chatroomId', 'startInNewSession'])
    .index('by_scheduledPromptId', ['scheduledPromptId'])
    .index('by_chatroom_terminalHandoffKey', ['chatroomId', 'terminalHandoffKey']),

  /** Slim selection headers; used only after per-room completeness is marked. */
  chatroom_messageReadModels: defineTable({
    messageId: v.id('chatroom_messages'),
    chatroomId: v.id('chatroom_rooms'),
    messageCreatedAt: v.number(),
    senderRole: v.string(),
    type: messageTypeValidator,
    isTimeline: v.boolean(),
    taskId: v.optional(v.id('chatroom_tasks')),
    /**
     * @deprecated Denormalized copy of chatroom_tasks.status; no code reads or writes it any more.
     * Source of truth is chatroom_tasks.status. Kept so historical rows still validate.
     * See docs/features/message-domain-and-pages.md.
     */
    taskStatus: v.optional(
      v.union(
        v.literal('pending'),
        v.literal('acknowledged'),
        v.literal('in_progress'),
        v.literal('completed'),
        v.literal('closed'),
        v.literal('backlog'),
        v.literal('pending_user_review'),
        v.literal('backlog_acknowledged')
      )
    ),
    acknowledgedAt: v.optional(v.number()),
  })
    .index('by_messageId', ['messageId'])
    .index('by_chatroom_createdAt', ['chatroomId', 'messageCreatedAt'])
    .index('by_chatroom_timeline_createdAt', ['chatroomId', 'isTimeline', 'messageCreatedAt']),

  chatroom_messageReadModelState: defineTable({
    chatroomId: v.id('chatroom_rooms'),
  }).index('by_chatroom', ['chatroomId']),

  /**
   * Materialized task counts per chatroom.
   * Updated atomically by task/backlog/queue mutations to avoid expensive full-table scans.
   * Falls back to computed counts if no record exists (migration safety).
   */
  chatroom_taskCounts: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    pending: v.number(),
    acknowledged: v.number(),
    inProgress: v.number(),
    completed: v.number(),
    queueSize: v.number(),
    backlogCount: v.number(),
    pendingReviewCount: v.number(),
  }).index('by_chatroom', ['chatroomId']),

  /**
   * Staging table for queued user messages.
   * Messages are stored here when received while a task is active.
   * On promotion, the message is copied to chatroom_messages and a task is created.
   * This ensures messages appear in chat history in task processing order.
   */
  chatroom_messageQueue: defineTable({
    // Which chatroom this queued message belongs to
    chatroomId: v.id('chatroom_rooms'),
    // Who sent this message (always 'user' for queued messages)
    senderRole: v.string(),
    // Routing target (the role that will process this message)
    targetRole: v.optional(v.string()),
    // Message content
    content: v.string(),
    // Always 'message' - only user messages get staged
    type: v.literal('message'),
    // Source platform for messages from external integrations (e.g. "scheduled", "telegram")
    sourcePlatform: v.optional(v.string()),
    // Attached backlog tasks for context
    attachedTaskIds: v.optional(v.array(v.id('chatroom_tasks'))),
    // Attached backlog items for context
    attachedBacklogItemIds: v.optional(v.array(v.id('chatroom_backlog'))),
    // Attached artifacts
    attachedArtifactIds: v.optional(v.array(v.id('chatroom_artifacts'))),
    // Attached chatroom messages for context
    attachedMessageIds: v.optional(v.array(v.id('chatroom_messages'))),
    attachedSnippets: v.optional(v.array(attachedSnippetValidator)),
    /** @deprecated Legacy DAG workflow attachments (see chatroom_messages.attachedWorkflowIds). */
    attachedWorkflowIds: v.optional(v.array(v.id('chatroom_workflows'))),
    // Queue ordering (lower = earlier in queue, older message)
    queuePosition: v.number(),
    // Scheduled prompt ID that triggered this queued message
    scheduledPromptId: v.optional(v.id('chatroom_scheduledPrompts')),
    /** @deprecated Retired with code:enhanced; nothing reads or writes it. Retained so existing documents still validate. */
    plannerEnhancerEnabled: v.optional(v.boolean()),
    // @deprecated Compatibility snapshot for older clients. Delivery ignores this value.
    conversationMode: v.optional(
      v.union(
        v.literal('chat'),
        v.literal('code'),
        // @deprecated Retired mode. Kept so historical rows validate; reads remap it to 'code'. Never write it.
        v.literal('code:enhanced')
      )
    ),
    startInNewSession: v.optional(v.boolean()),
    // Optional canonical TaskEnvelopeV1 snapshot (undefined = legacy scalars below)
    taskEnvelope: v.optional(taskEnvelopeV1Validator),
  })
    .index('by_chatroom', ['chatroomId'])
    .index('by_chatroom_queue', ['chatroomId', 'queuePosition']),

  /**
   * Tasks in chatrooms for queue management.
   * Tracks task lifecycle from creation through completion.
   * Only one task can be pending or in_progress at a time per chatroom.
   *
   * Task workflow: pending → acknowledged → in_progress → completed
   */
  chatroom_tasks: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    createdBy: v.string(), // 'user' or role name that created the task

    // Content (plain text only)
    content: v.string(),

    // Status tracking
    status: v.union(
      v.literal('pending'), // Ready for agent to pick up
      v.literal('acknowledged'), // Agent claimed task via get-next-task, not yet started
      v.literal('in_progress'), // Agent actively working on it
      v.literal('completed'), // Finished successfully

      // @deprecated - legacy backlog-origin statuses; exist in old records, remove after cleanup migration
      v.literal('closed'), // @deprecated - was terminal status for backlog tasks; now handled by chatroom_backlog
      v.literal('backlog'), // @deprecated - was initial status for backlog items; now handled by chatroom_backlog
      v.literal('pending_user_review'), // @deprecated - was intermediate backlog status; now handled by chatroom_backlog
      v.literal('backlog_acknowledged') // @deprecated - transitional status, migrated via migrateBacklogAcknowledgedToBacklog
    ),

    // Assignment
    assignedTo: v.optional(v.string()), // Role assigned to work on this

    // Link to source message (for auto-created tasks from user messages)
    sourceMessageId: v.optional(v.id('chatroom_messages')),

    // Backlog attachment tracking
    /** @deprecated Backlog attachment tracking moved to chatroom_backlog; kept so existing tasks still validate. */
    attachedTaskIds: v.optional(v.array(v.id('chatroom_tasks'))), // Backlog tasks attached to this task

    /**
     * @deprecated Origin was used to distinguish backlog vs chat tasks; all backlog items now
     * live in chatroom_backlog. Remove after the reference cleanup migration runs.
     */
    origin: v.optional(
      v.union(
        v.literal('backlog'), // @deprecated - all backlog items are now in chatroom_backlog table
        v.literal('chat') // Created from chat message
      )
    ),

    /** @deprecated Backlog scoring moved to chatroom_backlog; remove after cleanup. */
    complexity: v.optional(v.union(v.literal('low'), v.literal('medium'), v.literal('high'))),
    /** @deprecated Backlog scoring moved to chatroom_backlog; remove after cleanup. */
    value: v.optional(v.union(v.literal('low'), v.literal('medium'), v.literal('high'))),
    /** @deprecated Backlog scoring moved to chatroom_backlog; remove after cleanup. */
    priority: v.optional(v.number()),

    /** @deprecated Legacy parent-backlog-task link; remove after the reference cleanup migration. */
    parentTaskIds: v.optional(v.array(v.id('chatroom_tasks'))),

    // Timestamps
    createdAt: v.number(),
    updatedAt: v.number(),
    acknowledgedAt: v.optional(v.number()), // When agent claimed task via get-next-task
    startedAt: v.optional(v.number()), // When task read was called
    completedAt: v.optional(v.number()), // When task-complete was called

    // Queue ordering (lower = earlier in queue)
    queuePosition: v.number(),
    /** @deprecated Retired with code:enhanced; nothing reads or writes it. Retained so existing documents still validate. */
    plannerEnhancerEnabled: v.optional(v.boolean()),
    // @deprecated Compatibility snapshot for older clients. Delivery ignores this value.
    conversationMode: v.optional(
      v.union(
        v.literal('chat'),
        v.literal('code'),
        // @deprecated Retired mode. Kept so historical rows validate; reads remap it to 'code'. Never write it.
        v.literal('code:enhanced')
      )
    ),
    /** Originating user message for request-first enhancer enforcement. */
    originUserMessageId: v.optional(v.id('chatroom_messages')),
    /** @deprecated Retired with code:enhanced; nothing reads or writes it. Retained so existing documents still validate. */
    enhancerEnabledAtEnqueue: v.optional(v.boolean()),
    startInNewSession: v.optional(v.boolean()),
    // Optional canonical TaskEnvelopeV1 snapshot (undefined = legacy scalars below)
    taskEnvelope: v.optional(taskEnvelopeV1Validator),
    /** Execution receipt: when a requested new session was actually consumed. */
    sessionPolicyConsumedAt: v.optional(v.number()),
    /** Latest daemon delivery failure surfaced for this task. */
    deliveryFailure: v.optional(
      v.object({
        reason: taskDeliveryFailureReasonValidator,
        occurredAt: v.number(),
      })
    ),
    /** Latest daemon-owned task-status sync failure. Absent when Convex holds the daemon status. */
    syncFailure: v.optional(taskSyncFailureValidator),
    /**
     * @deprecated Retired daemon projection order; nothing reads or writes it.
     * Retained so existing documents validate; `unsetTaskProjectionOrder`
     * unsets it. Remove in Phase 2.
     */
    projectionOrder: v.optional(
      v.object({
        journalId: v.string(),
        sequence: v.number(),
      })
    ),
  })
    .index('by_chatroom', ['chatroomId'])
    .index('by_chatroom_status', ['chatroomId', 'status'])
    .index('by_chatroom_status_assignedTo', ['chatroomId', 'status', 'assignedTo'])
    .index('by_chatroom_queue', ['chatroomId', 'queuePosition'])
    .index('by_assignedTo_status', ['assignedTo', 'status'])
    .index('by_chatroom_assignedTo_originUserMessageId', [
      'chatroomId',
      'assignedTo',
      'originUserMessageId',
    ]),

  /** Slim per-task header for tasks in an active status. Read by daemon/taskStatus:listActive so it never loads chatroom_tasks.content.
   *  Invariant: a row exists iff task.status in {pending, acknowledged, in_progress} AND task.assignedTo !== undefined;
   *  its fields equal the task's. */
  chatroom_activeTaskHeaders: defineTable({
    taskId: v.id('chatroom_tasks'),
    chatroomId: v.id('chatroom_rooms'),
    status: v.union(v.literal('pending'), v.literal('acknowledged'), v.literal('in_progress')),
    assignedTo: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
    startInNewSession: v.optional(v.boolean()),
  })
    .index('by_taskId', ['taskId'])
    .index('by_chatroom', ['chatroomId']),

  /**
   * Slim projection of `chatroom_tasks.deliveryFailure`: one row per task whose
   * `deliveryFailure` is set; absence means none. `daemon/taskStatus:clearDeliveryFailure`
   * checks it first so the common no-op clear reads no task document.
   * Invariant: a row for task T exists iff `T.deliveryFailure` is set, with the same reason.
   * Only writer: src/domain/usecase/task/task-delivery-failure-projection.ts
   */
  chatroom_taskDeliveryFailures: defineTable({
    taskId: v.id('chatroom_tasks'),
    reason: taskDeliveryFailureReasonValidator,
  }).index('by_taskId', ['taskId']),

  /**
   * Slim timeline task-status signals — one row per FSM transition.
   * Chatroom-scoped only; webapp subscribes via by_chatroom_signalKey.
   */
  chatroom_timelineTaskStatusSignals: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    taskId: v.id('chatroom_tasks'),
    taskStatus: v.union(
      v.literal('pending'),
      v.literal('acknowledged'),
      v.literal('in_progress'),
      v.literal('completed'),
      v.literal('closed'),
      v.literal('backlog'),
      v.literal('pending_user_review'),
      v.literal('backlog_acknowledged')
    ),
    signalKey: v.string(),
    taskUpdatedAt: v.number(),
    source: v.optional(taskTransitionSourceValidator),
  }).index('by_chatroom_signalKey', ['chatroomId', 'signalKey']),

  /**
   * Backlog items for chatroom planning.
   * Long-lived planning items managed by the user, separate from active task queue.
   *
   * Lifecycle: backlog → pending_user_review → closed (or deleted)
   *
   * Items are promoted to chatroom_tasks when the user decides to execute them.
   */
  chatroom_backlog: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    createdBy: v.string(), // 'user' or role name that created the item

    // Content (plain text only)
    content: v.string(),

    // Status lifecycle
    status: v.union(
      v.literal('backlog'), // Sitting in the backlog, awaiting pickup
      v.literal('pending_user_review'), // Agent completed work, awaiting user confirmation
      v.literal('closed'), // User closed without completing
      v.literal('deleted') // Soft-deleted; retained for referential integrity
    ),

    // Assignment (when an agent is working on this item)
    assignedTo: v.optional(v.string()),

    // Timestamps
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),

    // Scoring fields for prioritization
    // Complexity: low = easy to implement, high = complex/risky
    complexity: v.optional(v.union(v.literal('low'), v.literal('medium'), v.literal('high'))),
    // Value: low = nice-to-have, high = critical/high-impact
    value: v.optional(v.union(v.literal('low'), v.literal('medium'), v.literal('high'))),
    // Priority: numeric priority for flexible ordering (higher = more important)
    priority: v.optional(v.number()),

    // Close reason - mandatory when closing via CLI, for audit trail
    closeReason: v.optional(v.string()),

    // Legacy reference - set during migration from chatroom_tasks
    // Used to remap attachedTaskIds/parentTaskIds in messages and tasks
    /** @deprecated Migration reference from the backlog split; removable after the reference cleanup migration. */
    legacyTaskId: v.optional(v.id('chatroom_tasks')),
    /** @deprecated Breakout rooms were removed. Present only on old documents; the purge migration unsets it. Remove after the cleanup release. */
    breakoutClaimChatroomId: v.optional(v.id('chatroom_rooms')),
    /** @deprecated See `breakoutClaimChatroomId`; the same purge migration unsets both. */
    breakoutClaimedAt: v.optional(v.number()),
  })
    .index('by_chatroom', ['chatroomId'])
    .index('by_chatroom_status', ['chatroomId', 'status'])
    .index('by_chatroom_priority', ['chatroomId', 'priority'])
    .index('by_legacy_task_id', ['legacyTaskId']),

  // ============================================================================
  // CLI AUTHENTICATION TABLES
  // Device authorization flow for CLI tools
  // ============================================================================

  /**
   * CLI auth requests for device authorization flow.
   * When a CLI runs `chatroom auth login`, it creates a pending auth request
   * and polls for approval. User approves via web browser.
   */
  cliAuthRequests: defineTable({
    // Unique request ID (generated by CLI, used for polling)
    requestId: v.string(),
    // Status of the auth request
    status: v.union(
      v.literal('pending'), // Waiting for user approval in browser
      v.literal('approved'), // User approved, session generated
      v.literal('denied'), // User denied the request
      v.literal('expired') // Request timed out (5 minutes)
    ),
    // The session ID generated upon approval (null until approved)
    sessionId: v.optional(v.string()),
    // User who approved the request (set upon approval)
    approvedBy: v.optional(v.id('users')),
    // Device/CLI metadata for user to verify
    deviceName: v.optional(v.string()),
    cliVersion: v.optional(v.string()),
    // Timestamps
    createdAt: v.number(),
    expiresAt: v.number(), // 5 minutes from creation
    approvedAt: v.optional(v.number()),
  })
    .index('by_requestId', ['requestId'])
    .index('by_status', ['status']),

  /**
   * CLI sessions for authenticated CLI tools.
   * Created when a CLI auth request is approved.
   * Validated on every CLI command.
   */
  cliSessions: defineTable({
    // The session ID (stored in ~/.chatroom/auth.jsonc)
    sessionId: v.string(),
    // User who owns this session
    userId: v.id('users'),
    // Whether the session is still valid
    isActive: v.boolean(),
    // Device/CLI metadata
    deviceName: v.optional(v.string()),
    cliVersion: v.optional(v.string()),
    // Timestamps
    createdAt: v.number(),
    /**
     * @deprecated Read/write chatroom_cliSessionLastUsedAt instead. Retained as
     * an optional migration input until the projection backfill has completed in
     * every environment; remove in a later release only after that rollout gate.
     */
    lastUsedAt: v.optional(v.number()),
    /**
     * @deprecated CLI sessions do not expire; retained only for compatibility
     * with documents created before expiry was removed.
     */
    expiresAt: v.optional(v.number()),
    // Revocation info
    revokedAt: v.optional(v.number()),
    revokedReason: v.optional(v.string()),
  })
    .index('by_sessionId', ['sessionId'])
    .index('by_userId', ['userId'])
    .index('by_userId_active', ['userId', 'isActive']),

  /**
   * Source of truth for CLI session last-use recency and ordered cleanup scans.
   * One row per CLI session. Distinct from session creation time (`createdAt`),
   * which remains on the parent row as the defensive fallback for the required
   * numeric `lastUsedAt` response field when a projection row is absent.
   */
  chatroom_cliSessionLastUsedAt: defineTable({
    cliSessionId: v.id('cliSessions'),
    lastUsedAt: v.number(),
  })
    .index('by_cliSessionId', ['cliSessionId'])
    .index('by_lastUsedAt', ['lastUsedAt']),

  /**
   * Source of truth for web session activity recency and ordered cleanup scans.
   * One row per web session. Sessions without an activity event legitimately
   * have no row; readers fall back to the parent `createdAt` for sorting.
   */
  chatroom_sessionLastActivityAt: defineTable({
    sessionId: v.id('sessions'),
    lastActivityAt: v.number(),
  })
    .index('by_sessionId', ['sessionId'])
    .index('by_lastActivityAt', ['lastActivityAt']),

  /**
   * User favorites for chatrooms.
   * Tracks which chatrooms a user has marked as favorite for quick access.
   */
  chatroom_favorites: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    userId: v.id('users'),
    createdAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_chatroomId', ['userId', 'chatroomId'])
    .index('by_chatroomId', ['chatroomId']),

  /**
   * Read cursors for tracking the last message a user has seen in each chatroom.
   * Used to compute unread indicators efficiently without subscribing to full message history.
   * One record per user per chatroom.
   */
  /**
   * Materialized per-user per-chatroom unread status.
   * Updated on message insert (set unread) and markAsRead (clear unread).
   * Replaces the expensive N+1 computation in listUnreadStatus.
   */
  chatroom_unreadStatus: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    userId: v.string(),
    hasUnread: v.boolean(),
    hasUnreadHandoff: v.boolean(),
    /** A handoff-to-user waits for the work queue to empty before notifying. */
    hasPendingHandoff: v.optional(v.boolean()),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_chatroomId', ['userId', 'chatroomId']),

  chatroom_read_cursors: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    userId: v.id('users'),
    // Timestamp of the last message the user has seen (compared against message _creationTime)
    lastSeenAt: v.number(),
    // When this cursor was last updated
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_chatroomId', ['userId', 'chatroomId']),

  /**
   * Artifacts for chatroom collaboration.
   * Stores versioned documents that can be attached to handoffs.
   */
  chatroom_artifacts: defineTable({
    chatroomId: v.id('chatroom_rooms'),

    // Artifact identity (stable across versions)
    artifactGroupId: v.string(), // UUID linking all versions

    // Document kind (document contract). Absent on rows written before kinds existed: read as 'note'.
    kind: v.optional(documentKindValidator),
    // The author role that published the document. Absent on legacy rows: read as 'unknown'.
    authorRole: v.optional(v.string()),

    // Artifact metadata
    filename: v.string(),
    // The version's display label: a caller-supplied description at publish time, else the
    // first H1 of `content`, else the filename stem (re-derived on every revision).
    description: v.optional(v.string()),
    mimeType: v.optional(v.string()), // Defaults to 'text/markdown' in mutations

    // Content
    content: v.string(),

    // Version tracking
    version: v.number(), // 1, 2, 3...
    isLatest: v.boolean(), // true for current version
    previousVersionId: v.optional(v.id('chatroom_artifacts')),

    // Tracking
    createdBy: v.string(),
    createdAt: v.number(),
  })
    .index('by_chatroom', ['chatroomId'])
    .index('by_group_latest', ['artifactGroupId', 'isLatest'])
    .index('by_chatroom_and_filename_latest', ['chatroomId', 'filename', 'isLatest']),

  /**
   * Slim projection of `chatroom_artifacts` for `documents.list`: one row per artifact row
   * whose `isLatest` is true, without `content`. The list reads it newest-first with
   * `.take(limit)`, so its cost is bounded by the page it returns instead of by the room's
   * whole version history.
   * Invariant: a header for artifact A exists iff A exists with `isLatest` true, and its
   * fields equal A's projected fields (`kind` normalized to 'note' for legacy rows).
   * Only writer: src/domain/usecase/document/document-header.ts
   */
  chatroom_documentHeaders: defineTable({
    artifactId: v.id('chatroom_artifacts'),
    chatroomId: v.id('chatroom_rooms'),
    artifactGroupId: v.string(),
    // Normalized at write time: a legacy artifact without `kind` is projected as 'note'.
    kind: documentKindValidator,
    // Absent on legacy rows; the list reads it as 'unknown'.
    authorRole: v.optional(v.string()),
    filename: v.string(),
    description: v.optional(v.string()),
    version: v.number(),
    // The latest version's createdAt; the list's ordering key.
    createdAt: v.number(),
  })
    .index('by_artifactId', ['artifactId'])
    .index('by_chatroom_createdAt', ['chatroomId', 'createdAt'])
    .index('by_chatroom_kind_createdAt', ['chatroomId', 'kind', 'createdAt']),

  // ============================================================================
  // FILE ATTACHMENT TABLES
  // Binary files attached to user-addressed handoffs
  // ============================================================================

  /**
   * Uploaded files bound to handoffs addressed to the user.
   * Lifecycle: pending_upload → uploaded → attached.
   */
  chatroom_fileAttachments: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    ownerUserId: v.id('users'),
    uploadedByRole: v.string(),
    filename: v.string(),
    mimeType: v.string(),
    sizeBytes: v.number(),
    status: fileAttachmentStatusValidator,
    storageId: v.optional(v.id('_storage')),
    messageId: v.optional(v.id('chatroom_messages')),
    createdAt: v.number(),
    uploadedAt: v.optional(v.number()),
    attachedAt: v.optional(v.number()),
    expiresAt: v.optional(v.number()),
  })
    .index('by_status_expiresAt', ['status', 'expiresAt'])
    .index('by_owner_status_attachedAt', ['ownerUserId', 'status', 'attachedAt'])
    // Supports the bounded live-row count behind the per-owner pending cap.
    .index('by_owner_status_expiresAt', ['ownerUserId', 'status', 'expiresAt'])
    .index('by_owner_status_sizeBytes', ['ownerUserId', 'status', 'sizeBytes'])
    .index('by_chatroom_status_attachedAt', ['chatroomId', 'status', 'attachedAt'])
    .index('by_chatroom_status_sizeBytes', ['chatroomId', 'status', 'sizeBytes']),

  /**
   * Materialized storage usage counters for quota enforcement.
   * `chatroomId` undefined = the user's total across all chatrooms.
   */
  chatroom_fileStorageUsage: defineTable({
    userId: v.id('users'),
    chatroomId: v.optional(v.id('chatroom_rooms')),
    bytes: v.number(),
    fileCount: v.number(),
    updatedAt: v.number(),
  }).index('by_userId_chatroomId', ['userId', 'chatroomId']),

  /** Per-user storage quota override; absent = DEFAULT_USER_FILE_QUOTA_BYTES. */
  chatroom_userFileStorageSettings: defineTable({
    userId: v.id('users'),
    quotaBytes: v.number(),
    updatedAt: v.number(),
  }).index('by_userId', ['userId']),

  /** Per-chatroom storage quota override; absent = DEFAULT_CHATROOM_FILE_QUOTA_BYTES. */
  chatroom_fileStorageSettings: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    quotaBytes: v.number(),
    updatedBy: v.id('users'),
    updatedAt: v.number(),
  }).index('by_chatroomId', ['chatroomId']),

  // ============================================================================
  // MACHINE MANAGEMENT TABLES
  // Remote machine identity and command execution
  // ============================================================================

  /**
   * Registered machines for remote agent management.
   * Each machine has a stable UUID and is owned by a user.
   */
  chatroom_machines: defineTable({
    // UUID generated by CLI (stored in ~/.chatroom/machine.json)
    machineId: v.string(),
    // Owner user ID (from authenticated CLI session)
    userId: v.id('users'),
    // Machine hostname
    hostname: v.string(),
    // Optional user-defined display name for this machine
    alias: v.optional(v.string()),
    // Operating system (darwin, linux, win32)
    os: v.string(),
    /** @deprecated Capability discovery moved to chatroom_machineCapabilities. */
    availableHarnesses: v.optional(v.array(agentHarnessValidator)),
    /** @deprecated Capability discovery moved to chatroom_machineCapabilities. */
    harnessVersions: v.optional(
      v.record(
        v.string(),
        v.object({
          version: v.string(),
          major: v.number(),
        })
      )
    ),
    // @deprecated Capability discovery is read from chatroom_machineCapabilities.
    availableModels: v.optional(
      v.union(v.record(v.string(), v.array(v.string())), v.array(v.string()))
    ),
    // When machine was first registered
    registeredAt: v.number(),
    /** @deprecated Recency moved to chatroom_machineLiveness. */
    lastSeenAt: v.optional(v.number()),
    /** @deprecated Connectivity moved to chatroom_machineStatus. */
    daemonConnected: v.optional(v.boolean()),
    // Last time the user requested a capabilities refresh for this machine (cooldown)
    lastCapabilitiesRefreshRequestedAt: v.optional(v.number()),
    /**
     * Machine kind. Absent means 'registered' (see `normalizeMachineType`).
     * Phase 1 keeps the retired legacy `'ephemeral'` literal accepted until
     * `purgeEphemeralFleetMachines` removes those rows. Phase 2 narrows it.
     */
    type: v.optional(machineTypeValidator),
    /** @deprecated Retired legacy ephemeral field, removed in Phase 2. */
    fleetState: v.optional(ephemeralFleetStateValidator),
    /** @deprecated Retired legacy ephemeral field, removed in Phase 2. */
    fleetImage: v.optional(v.string()),
    /** @deprecated Retired legacy ephemeral field, removed in Phase 2. */
    fleetCreatedAt: v.optional(v.number()),
    /** @deprecated Retired legacy ephemeral field, removed in Phase 2. */
    fleetSyncedAt: v.optional(v.number()),
  })
    // machineId is client-generated (UUID). Convex doesn't support unique indexes,
    // so uniqueness is enforced at the application layer in register() mutation.
    // Convex mutations are serializable, so the check-then-insert is race-safe.
    .index('by_machineId', ['machineId'])
    .index('by_userId', ['userId']),

  /**
   * Machine liveness data - volatile fields separated from the main machine record
   * to prevent heartbeat-triggered cascading re-evaluations.
   *
   * Updated by daemonHeartbeat on every heartbeat. Queries that only need static
   * machine info (hostname, harnesses, etc.) read from chatroom_machines and
   * won't re-trigger when liveness data changes.
   */
  chatroom_machineLiveness: defineTable({
    machineId: v.string(),
    lastSeenAt: v.number(),
    /** @deprecated Connectivity is represented by chatroom_machineStatus.status. */
    daemonConnected: v.optional(v.boolean()),
  }).index('by_machineId', ['machineId']),

  /**
   * Materialized machine online/offline status.
   * Written only on actual state transitions to avoid subscription invalidation.
   * The cron job transitions online→offline; daemonHeartbeat transitions offline→online.
   */
  chatroom_machineStatus: defineTable({
    machineId: v.string(),
    status: v.union(v.literal('online'), v.literal('offline')),
    lastTransitionAt: v.number(),
  })
    .index('by_machineId', ['machineId'])
    .index('by_status', ['status']),

  /**
   * Machine deletion job. `machines.deleteMachine` / the 90-day cleanup insert it (status 'purging'),
   * `machineDeletion.purgeBatch` advances it, `sweepMachineDeletions` restarts dead chains.
   * Doubles as the register guard (no re-register while 'purging') and the idempotent-repeat signal.
   */
  chatroom_machineDeletions: defineTable({
    machineId: v.string(),
    userId: v.id('users'),
    initiatedBy: v.union(v.literal('user'), v.literal('system')),
    status: v.union(v.literal('purging'), v.literal('completed'), v.literal('failed')),
    requestedAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
    batchCount: v.number(),
    restartCount: v.number(),
    deletedRowCount: v.number(),
    detachedWorkspaceCount: v.number(),
    lastError: v.optional(v.string()),
  })
    .index('by_machineId', ['machineId'])
    .index('by_status_updatedAt', ['status', 'updatedAt']),

  /**
   * @deprecated Retired ephemeral machine credential. Phase 1 keeps the table
   * so existing rows validate and `purgeEphemeralMachineCredentials` can delete
   * them. Phase 2 drops the table definition.
   */
  chatroom_machineCredentials: defineTable({
    /** The retired ephemeral machine this credential acted for. */
    machineId: v.string(),
    /** Owner, bound at mint from the delegating host CLI session. */
    userId: v.id('users'),
    /** SHA-256 hex of the bearer value. The raw value is never stored. */
    tokenHash: v.string(),
    /** The host CLI session that minted it. One level of delegation. */
    delegatingCliSessionId: v.id('cliSessions'),
    createdAt: v.number(),
    revokedAt: v.optional(v.number()),
    /** @deprecated Kept as a schema-local union until Phase 2 drops the table. */
    revokedReason: v.optional(
      v.union(
        v.literal('superseded'),
        v.literal('machine-deleted'),
        v.literal('host-session-revoked'),
        v.literal('start-request-lost'),
        v.literal('setup-timeout')
      )
    ),
  })
    .index('by_tokenHash', ['tokenHash'])
    .index('by_machineId', ['machineId'])
    .index('by_delegatingCliSessionId', ['delegatingCliSessionId']),

  /**
   * One attempt to prepare an ephemeral chatroom workspace from the backend.
   *
   * Owner-scoped and host-claimed. The host writes progress and the terminal
   * outcome; the backend sweep writes every time-based transition (queue
   * deadline, lease expiry, run deadline and retention). The row never contains
   * a credential, a token or a Docker command line.
   *
   * Phase 1 stored step and error validators accept both the active host-only
   * literals and the retired Docker-era literals. `machineId` is retained as a
   * deprecated optional field until Phase 2.
   */
  chatroom_ephemeralStartRequests: defineTable({
    userId: v.id('users'),
    idempotencyKey: v.string(),
    status: ephemeralStartStatusValidator,
    steps: v.array(ephemeralStartStepValidator),
    currentStep: v.optional(ephemeralStartStoredStepIdValidator),
    attemptCount: v.number(),
    hostId: v.optional(v.string()),
    hostName: v.optional(v.string()),
    claimedBySessionId: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    /** @deprecated Retired Docker-era machine id; no writer after Phase 1. */
    machineId: v.optional(v.string()),
    /**
     * The workspace host that must claim this request. Absent keeps the
     * any-host claim. Set when a workspace copy pins the source to one host.
     */
    targetHostId: v.optional(v.string()),
    queueDeadline: v.number(),
    runDeadline: v.optional(v.number()),
    errorCategory: v.optional(ephemeralStartStoredErrorValidator),
    failedStep: v.optional(ephemeralStartStoredStepIdValidator),
    errorMessage: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
    expiresAt: v.optional(v.number()),
  })
    .index('by_userId_idempotencyKey', ['userId', 'idempotencyKey'])
    .index('by_userId_status_queueDeadline', ['userId', 'status', 'queueDeadline'])
    .index('by_status_queueDeadline', ['status', 'queueDeadline'])
    .index('by_status_leaseExpiresAt', ['status', 'leaseExpiresAt'])
    .index('by_status_runDeadline', ['status', 'runDeadline'])
    .index('by_expiresAt', ['expiresAt'])
    .index('by_machineId', ['machineId']),

  /**
   * Fleet host presence (slice 4). One row per owner and stable fleet id.
   *
   * A host writes its row when it claims and renews a start request. The row is
   * host state, never machine state: it is not written into `chatroom_machines`,
   * `chatroom_machineStatus` or `chatroom_machineLiveness`.
   */
  chatroom_fleetHosts: defineTable({
    userId: v.id('users'),
    fleetHostId: v.string(),
    hostName: v.string(),
    /**
     * The registered machine the host runs beside, when it has one. The
     * ephemeral-chatroom flow targets the host that serves the parent
     * workspace's machine; a host with no machine advertises nothing.
     */
    servedMachineId: v.optional(v.string()),
    lastSeenAt: v.number(),
    createdAt: v.number(),
  })
    .index('by_userId_fleetHostId', ['userId', 'fleetHostId'])
    .index('by_userId_lastSeenAt', ['userId', 'lastSeenAt'])
    .index('by_lastSeenAt', ['lastSeenAt']),

  /**
   * User-intent project roots for a machine. One row per root so two browser tabs never
   * overwrite each other's edits; uniqueness/nesting/limit are enforced in the serializable
   * mutation (`src/domain/usecase/machine/project-roots.ts`). Tiny, low-frequency writes.
   * The daemon learns about changes through a coalesced `daemon.syncProjectRoots` inbox nudge.
   */
  chatroom_machineProjectRoots: defineTable({
    machineId: v.string(),
    userId: v.id('users'),
    path: v.string(), // normalized by normalizeProjectRoot
    addedAt: v.number(),
  })
    .index('by_machineId', ['machineId'])
    .index('by_machine_path', ['machineId', 'path']),

  /**
   * Model visibility filters for a machine's harness.
   * Machine-level - shared across all users and chatrooms.
   * Hidden models appear greyed-out in the UI but are still visible.
   */
  chatroom_machineModelFilters: defineTable({
    // Machine these filters apply to
    machineId: v.string(),
    // Harness these filters apply to
    agentHarness: agentHarnessValidator,
    // Individual model IDs to hide (e.g. "anthropic/claude-haiku-4-5")
    hiddenModels: v.array(v.string()),
    // Provider prefixes to hide all models for (e.g. "anthropic")
    hiddenProviders: v.array(v.string()),
    // Last updated
    updatedAt: v.number(),
  }).index('by_machine_harness', ['machineId', 'agentHarness']),

  /** User favorites for agentic search harness+model configs. Scoped per machine. */
  chatroom_searchConfigFavorites: defineTable({
    userId: v.id('users'),
    machineId: v.string(),
    favorites: v.array(
      v.object({
        harnessName: v.string(),
        modelKey: v.string(),
      })
    ),
    updatedAt: v.number(),
  }).index('by_user_machine', ['userId', 'machineId']),

  /** Per-user ranked harness+model favorites for a machine+role scope. */
  chatroom_machineConfigFavorites: defineTable({
    userId: v.id('users'),
    machineId: v.string(),
    /** Scoped to machine+team+role — format: team_<teamId>#role_<role> (NOT chatroom-scoped) */
    teamRoleKey: v.string(),
    /** Ordered list — index 0 = top rank */
    favorites: v.array(
      v.object({
        agentHarness: agentHarnessValidator,
        model: v.string(),
      })
    ),
    updatedAt: v.number(),
  }).index('by_user_machine_teamRole', ['userId', 'machineId', 'teamRoleKey']),

  /**
   * A named harness and model configuration for the roles of one team structure.
   * Scoped per user, machine and team kind. This is not a built-in `TeamPreset`.
   * Only roles with a saved launch configuration are stored.
   */
  chatroom_agentModelPresets: defineTable({
    userId: v.id('users'),
    machineId: v.string(),
    /** Canonical team kind, e.g. `trio`. Matches the favourite scope team id. */
    teamId: v.string(),
    /** Trimmed display name, 1 to 40 characters. */
    name: v.string(),
    /** `name` trimmed and lower-cased. The case-insensitive uniqueness key. */
    nameKey: v.string(),
    entries: v.array(
      v.object({
        role: v.string(),
        agentHarness: agentHarnessValidator,
        model: v.string(),
      })
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user_machine_team', ['userId', 'machineId', 'teamId'])
    .index('by_user_machine_team_nameKey', ['userId', 'machineId', 'teamId', 'nameKey']),

  /** The active agent model preset for one chatroom. At most one row per chatroom. */
  chatroom_agentModelPresetSelections: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    userId: v.id('users'),
    presetId: v.id('chatroom_agentModelPresets'),
    updatedAt: v.number(),
  })
    .index('by_chatroom', ['chatroomId'])
    .index('by_presetId', ['presetId']),

  /**
   * @deprecated Compatibility-only schema for rows created before launch
   * requests became the webapp's durable snapshot. No production code reads
   * or writes this table.
   */
  chatroom_agentDesiredConfigs: defineTable({
    teamRoleKey: v.string(),
    chatroomId: v.id('chatroom_rooms'),
    role: v.string(),
    workspaceId: v.optional(v.id('chatroom_workspaces')),
    type: agentTypeValidator,
    machineId: v.optional(v.string()),
    agentHarness: v.optional(agentHarnessValidator),
    model: v.optional(v.string()),
    workingDir: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    enabled: v.optional(v.boolean()),
  })
    .index('by_teamRoleKey', ['teamRoleKey'])
    .index('by_chatroom', ['chatroomId'])
    .index('by_machineId', ['machineId'])
    .index('by_chatroom_workspace_role', ['chatroomId', 'workspaceId', 'role']),

  /**
   * Latest exact launch request submitted by the webapp for a chatroom role.
   *
   * This is a durable request snapshot, not desired runtime state. The daemon
   * receives the same values through chatroom_machineCommandInbox and remains
   * authoritative for what actually runs.
   */
  chatroom_agentLastSentLaunchRequests: defineTable({
    requestKey: v.string(),
    requestId: v.string(),
    commandId: v.string(),
    chatroomId: v.id('chatroom_rooms'),
    teamStructureId: v.string(),
    role: v.string(),
    agentType: agentTypeValidator,
    machineId: v.string(),
    workspaceId: v.optional(v.id('chatroom_workspaces')),
    agentHarness: agentHarnessValidator,
    model: v.string(),
    workingDir: v.string(),
    reason: v.string(),
    wantResume: v.boolean(),
    requestedBy: v.id('users'),
    requestedAt: v.number(),
  })
    .index('by_requestKey', ['requestKey'])
    .index('by_chatroom', ['chatroomId'])
    .index('by_chatroom_role', ['chatroomId', 'role'])
    .index('by_machineId', ['machineId']),

  /**
   * One routing and launch-configuration record per (chatroom, role).
   * The sole routing authority for task delivery to a role.
   * Invariant: at most one row per (chatroomId, normalized role).
   */
  chatroom_agentRolePlacements: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    role: v.string(),
    machineId: v.string(),
    workspaceId: v.optional(v.id('chatroom_workspaces')),
    agentHarness: agentHarnessValidator,
    model: v.string(),
    workingDir: v.string(),
    updatedAt: v.number(),
  })
    .index('by_chatroom_role', ['chatroomId', 'role'])
    .index('by_machineId', ['machineId'])
    .index('by_chatroom', ['chatroomId']),

  /**
   * @deprecated Compatibility-only schema for rows created by the removed
   * desired-state reconciler. Daemon lifecycle state is now projected into
   * chatroom_agentRoleStatusReadModel.
   */
  chatroom_agentRuntimeStates: defineTable({
    desiredConfigId: v.id('chatroom_agentDesiredConfigs'),
    chatroomId: v.id('chatroom_rooms'),
    role: v.string(),
    workspaceId: v.optional(v.id('chatroom_workspaces')),
    machineId: v.optional(v.string()),
    status: v.union(
      v.literal('offline'),
      v.literal('starting'),
      v.literal('waiting'),
      v.literal('working'),
      v.literal('stopping'),
      v.literal('error')
    ),
    desiredState: v.optional(v.union(v.literal('running'), v.literal('stopped'))),
    circuitState: v.optional(
      v.union(v.literal('closed'), v.literal('open'), v.literal('half-open'))
    ),
    circuitOpenedAt: v.optional(v.number()),
    pid: v.optional(v.number()),
    startedAt: v.optional(v.number()),
    actualWorkingDir: v.optional(v.string()),
    actualHarness: v.optional(agentHarnessValidator),
    actualModel: v.optional(v.string()),
    wantResume: v.optional(v.boolean()),
    lastSeenAt: v.optional(v.number()),
    updatedAt: v.number(),
    error: v.optional(
      v.object({
        code: v.string(),
        message: v.string(),
        occurredAt: v.number(),
      })
    ),
  })
    .index('by_desiredConfig', ['desiredConfigId'])
    .index('by_chatroom_role', ['chatroomId', 'role'])
    .index('by_chatroom_workspace_role', ['chatroomId', 'workspaceId', 'role'])
    .index('by_machineId', ['machineId']),

  /**
   * Consumer-facing per-role status read model.
   *
   * This is the single derived projection for frontend subscriptions. Domain
   * decisions must continue to use team config, lifecycle facts, tasks, and jobs.
   */
  chatroom_agentRoleStatusReadModel: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    /** Workspace owning this role instance when it was launched from a workspace. */
    workspaceId: v.optional(v.id('chatroom_workspaces')),
    role: v.string(),
    roleKind: v.union(v.literal('persistent'), v.literal('ephemeral')),
    agentType: v.optional(agentTypeValidator),
    status: v.union(
      v.literal('offline'),
      v.literal('starting'),
      v.literal('waiting'),
      v.literal('working'),
      v.literal('stopping'),
      v.literal('error')
    ),
    machineId: v.optional(v.string()),
    /** Workspace directory associated with the role at projection time. */
    workingDir: v.optional(v.string()),
    /** Process identity observed by the daemon; not a backend-owned process record. */
    observedPid: v.optional(v.number()),
    observedAt: v.optional(v.number()),
    lastSeenAt: v.optional(v.number()),
    lastSeenAction: v.optional(v.string()),
    /** @deprecated Structural identity resolves from chatroom_activeTeamStructures. */
    teamId: v.optional(v.string()),
    /** @deprecated Replaced by status. */
    operationalState: v.optional(
      v.union(
        v.literal('running'),
        v.literal('stopped'),
        v.literal('starting'),
        v.literal('circuit_open')
      )
    ),
    /** @deprecated Replaced by status. */
    viewState: v.optional(
      v.union(
        v.literal('idle'),
        v.literal('running'),
        v.literal('stopped'),
        v.literal('starting'),
        v.literal('circuit_open')
      )
    ),
    /** @deprecated Daemon-owned process state is represented by status and observed fields. */
    isAlive: v.optional(v.boolean()),
    /** @deprecated Derived convenience field; the daemon-fed status is canonical. */
    isRunning: v.optional(v.boolean()),
    /** @deprecated Connectivity is machine-scoped, not role-projection state. */
    daemonConnected: v.optional(v.boolean()),
    /** @deprecated No current reader or writer; task acceptance is read from status. Retained so existing rows still validate. */
    acceptsTasks: v.optional(v.boolean()),
    revisionKey: v.optional(v.string()),
    /** Latest daemon event timestamp accepted for this role. */
    lastEventAt: v.optional(v.number()),
    /**
     * Causal position of the latest accepted daemon fact for this row. Compared
     * only within the same lifecycle journal; the wall-clock timestamp above is
     * monotonic display/compatibility data.
     */
    lastLifecycleOrder: v.optional(v.object({ journalId: v.string(), sequence: v.number() })),
    activeWork: v.optional(
      v.union(
        v.object({ kind: v.literal('task'), id: v.string() }),
        v.object({ kind: v.literal('enhancer_job'), id: v.string() })
      )
    ),
    error: v.optional(
      v.object({
        source: v.union(
          v.literal('configuration'),
          v.literal('runtime'),
          v.literal('task'),
          v.literal('enhancer'),
          v.literal('stop')
        ),
        code: v.string(),
        message: v.string(),
        occurredAt: v.number(),
      })
    ),
    projectedAt: v.number(),
  })
    .index('by_chatroom', ['chatroomId'])
    .index('by_chatroom_role', ['chatroomId', 'role'])
    .index('by_chatroom_workspace_role', ['chatroomId', 'workspaceId', 'role'])
    .index('by_machineId', ['machineId']),

  /**
   * One row per user-initiated "refresh capabilities" wave from the webapp.
   * Per-machine outcomes live in `chatroom_capabilities_refresh_machine_results`.
   */
  chatroom_capabilities_refresh_batches: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    userId: v.id('users'),
    createdAt: v.number(),
    expectedMachineCount: v.number(),
    /** Machine result rows no longer in `pending` (completed / skipped_no_changes / failed). */
    finishedMachineCount: v.number(),
    aggregateStatus: v.union(
      v.literal('pending'),
      v.literal('completed'),
      v.literal('partial'),
      v.literal('failed')
    ),
  })
    .index('by_chatroom_created', ['chatroomId', 'createdAt'])
    .index('by_aggregateStatus_created', ['aggregateStatus', 'createdAt']),

  chatroom_capabilities_refresh_machine_results: defineTable({
    batchId: v.id('chatroom_capabilities_refresh_batches'),
    chatroomId: v.id('chatroom_rooms'),
    machineId: v.string(),
    status: v.union(
      v.literal('pending'),
      v.literal('completed'),
      v.literal('skipped_no_changes'),
      v.literal('failed')
    ),
    createdAt: v.number(),
    finishedAt: v.optional(v.number()),
    errorMessage: v.optional(v.string()),
    /** Per-harness offered-model count in the snapshot this result reports (new daemons only). */
    modelCounts: v.optional(v.record(v.string(), v.number())),
  })
    .index('by_batchId', ['batchId'])
    .index('by_batchId_machineId', ['batchId', 'machineId'])
    .index('by_machineId', ['machineId']),

  /**
   * @deprecated Retired native folder picker. No writers and no readers: the webapp browses through
   * `chatroom_folderBrowseSessions` instead. The table, its rows, and its machine-deletion purge
   * registration stay until a follow-up purge is approved. Do not add new work here.
   */
  chatroom_folderPickerRequests: defineTable({
    userId: v.id('users'),
    machineId: v.string(),
    status: v.union(
      v.literal('pending'),
      v.literal('completed'),
      v.literal('cancelled'),
      v.literal('failed')
    ),
    selectedPath: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    createdAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index('by_userId_created', ['userId', 'createdAt'])
    .index('by_machineId', ['machineId']),

  /**
   * Ephemeral remote folder-browse session. Created by `folderBrowse.open`, advanced in place by
   * `folderBrowse.navigate` (monotonic `navSeq`, latest wins) and reported by the daemon through
   * `folderBrowse.reportListing`. Read by id (web) and by `by_machine_state` pending (daemon) only;
   * `by_user_machine` serves eviction and `by_machine_state` also serves the machine purge.
   * Deleted by close, idle expiry, eviction, or machine purge. Never stores a selected path.
   */
  chatroom_folderBrowseSessions: defineTable({
    userId: v.id('users'),
    machineId: v.string(),
    state: folderBrowseStateValidator,
    navSeq: v.number(),
    requestedPath: v.union(v.string(), v.null()), // null = the daemon's home directory
    showHidden: v.boolean(),
    filter: v.optional(v.string()),
    /**
     * Present when the latest request is a search; absent for a listing request.
     * `navigate` clears it. The pending search request is served by `daemonPending`.
     */
    search: v.optional(
      v.object({
        query: v.string(), // trimmed, 1..FOLDER_BROWSE_MAX_FILTER_LENGTH
        rootPath: v.string(), // normalized absolute POSIX path
        kind: folderBrowseSearchKindValidator,
      })
    ),
    pendingSince: v.optional(v.number()),
    error: v.optional(
      v.object({
        code: folderBrowseErrorCodeValidator,
        message: v.string(),
        path: v.string(),
      })
    ),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index('by_machine_state', ['machineId', 'state'])
    .index('by_user_machine', ['userId', 'machineId'])
    .index('by_expiresAt', ['expiresAt']),

  /**
   * The one current listing of a browse session. Replaced per navigation; never history.
   * Read by id only (`by_browseId`); `by_machineId` exists only for the machine-delete purge.
   */
  chatroom_folderBrowseListings: defineTable({
    browseId: v.id('chatroom_folderBrowseSessions'),
    userId: v.id('users'),
    machineId: v.string(),
    seq: v.number(),
    requestedPath: v.union(v.string(), v.null()),
    path: v.string(),
    parentPath: v.union(v.string(), v.null()),
    entries: v.array(folderBrowseEntryValidator),
    dirCount: v.number(),
    fileCount: v.number(),
    hiddenCount: v.number(),
    truncated: v.boolean(),
    complete: v.boolean(),
    selectable: v.boolean(),
    listedAt: v.number(),
  })
    .index('by_browseId', ['browseId'])
    .index('by_machineId', ['machineId']),

  /**
   * The one current search result of a browse session. Replaced per search; never history.
   * Read by id only (`by_browseId`); `by_machineId` exists only for the machine-delete purge.
   * Deleted with its session by close, eviction, expiry cleanup, or machine purge.
   */
  chatroom_folderBrowseSearches: defineTable({
    browseId: v.id('chatroom_folderBrowseSessions'),
    userId: v.id('users'),
    machineId: v.string(),
    seq: v.number(),
    query: v.string(),
    rootPath: v.string(),
    kind: folderBrowseSearchKindValidator,
    requestedAt: v.number(),
    complete: v.boolean(),
    truncated: v.boolean(),
    results: v.array(folderBrowseSearchEntryValidator),
  })
    .index('by_browseId', ['browseId'])
    .index('by_machineId', ['machineId']),

  /**
   * Git clone requests initiated from the New Chatroom wizard.
   * The daemon is the sole writer of progress/result fields.
   * Read only by id from the initiating tab. No list queries. `by_machineId` exists only
   * for the machine-delete purge; never subscribe through it.
   */
  chatroom_gitCloneRequests: defineTable({
    userId: v.id('users'),
    machineId: v.string(),
    repoUrl: v.string(),
    targetPath: v.string(), // normalized absolute path
    status: gitCloneStatusValidator,
    progressPhase: v.optional(v.string()),
    progressPercent: v.optional(v.number()),
    errorCode: v.optional(gitCloneErrorCodeValidator),
    errorMessage: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
  }).index('by_machineId', ['machineId']),

  /**
   * Transient repository-ledger snapshot requests (`api.repositoryLedger.*`). One row per on-demand
   * request. Never a durable synced ledger: rows and chunks are removed after `expiresAt` by
   * `cleanupExpiredLedgerRequests`. Read by id only. `by_machineId_createdAt` serves request reuse
   * and the machine-delete purge; never subscribe through it.
   */
  chatroom_repositoryLedgerRequests: defineTable({
    userId: v.id('users'),
    machineId: v.string(),
    rescan: v.boolean(),
    status: v.union(v.literal('pending'), v.literal('completed'), v.literal('failed')),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
    expiresAt: v.number(), // pending: createdAt + command TTL; terminal: completedAt + snapshot TTL
    errorMessage: v.optional(v.string()),
    repositoryCount: v.optional(v.number()),
    /**
     * Entries the snapshot omits: invalid, over-long or duplicate paths, including entries the daemon
     * dropped before sending. Entries past LEDGER_MAX_ENTRIES are not counted; they set `truncated`.
     */
    invalidPathCount: v.optional(v.number()),
    truncated: v.optional(v.boolean()),
    ledgerGeneratedAt: v.optional(v.number()),
    roots: v.optional(v.array(ledgerRootValidator)),
    /** Roots the snapshot omits: paths over LEDGER_MAX_PATH_LENGTH, plus roots past LEDGER_MAX_ROOTS. */
    omittedRootCount: v.optional(v.number()),
  })
    .index('by_machineId_createdAt', ['machineId', 'createdAt'])
    .index('by_expiresAt', ['expiresAt']),

  /**
   * Snapshot entries, split into chunks so each document stays under 1 MiB. Written atomically with
   * the terminal request row (slice 3A-2). Transient, like the request row.
   * `by_machineId` exists only for the machine-delete purge; never subscribe through it.
   */
  chatroom_repositoryLedgerChunks: defineTable({
    requestId: v.id('chatroom_repositoryLedgerRequests'),
    machineId: v.string(),
    chunkIndex: v.number(),
    entries: v.array(ledgerEntryValidator),
  })
    .index('by_request_chunk', ['requestId', 'chunkIndex'])
    .index('by_machineId', ['machineId']),

  /**
   * Machine backup requests: an inventory snapshot (transient, like the ledger snapshot) or an
   * ephemeral download copy that owns one `_storage` blob. Every row has one `expiresAt` that the lifecycle
   * maintains. `by_machineId_createdAt` serves request reuse, the active-download lookup, and the machine purge;
   * never subscribe through it. No chatroomId/workspaceId/workingDir, so it is not chatroom-keyed.
   */
  chatroom_machineBackupRequests: defineTable({
    userId: v.id('users'),
    machineId: v.string(),
    kind: v.union(v.literal('inventory'), v.literal('download')),
    status: machineBackupStatusValidator,
    createdAt: v.number(),
    updatedAt: v.number(),
    expiresAt: v.number(),
    filename: v.optional(v.string()),
    sizeBytes: v.optional(v.number()),
    sha256: v.optional(v.string()),
    storageId: v.optional(v.id('_storage')),
    uploadAttempts: v.optional(v.number()),
    preparingAt: v.optional(v.number()),
    readyAt: v.optional(v.number()),
    lastDownloadStartedAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
    inventoryDir: v.optional(v.string()),
    stackFound: v.optional(v.boolean()),
    backups: v.optional(v.array(inventoryEntryValidator)),
    totalCount: v.optional(v.number()),
    totalBytes: v.optional(v.number()),
    newestAt: v.optional(v.number()),
    truncated: v.optional(v.boolean()),
    errorCode: v.optional(backupErrorCodeValidator),
    errorMessage: v.optional(v.string()),
  })
    .index('by_machineId_createdAt', ['machineId', 'createdAt'])
    .index('by_expiresAt', ['expiresAt']),

  // ============================================================================
  // EVENT STREAM TABLE
  // Append-only log of all significant events in the chatroom system.
  // Used for crash recovery, audit, and daemon-driven reactions.
  // ============================================================================

  /**
   * Immutable event log for the chatroom system.
   * Each row represents one discrete event. Consumers read forward from a
   * checkpoint and react to events without fetching additional data.
   */
  /** Short-lived nudge/claim/ack inbox; remove legacy shim after daemon migration. */
  chatroom_machineCommandInbox: defineTable(
    v.union(
      v.object({
        machineId: v.string(),
        command: v.union(machineCommandPayloadValidator, legacyBreakoutMachineCommandValidator),
        createdAt: v.number(),
        deadline: v.number(),
        attemptCount: v.number(),
        status: v.literal('pending'),
        /** Present on a durable, room-wide team-switch stop barrier. */
        teamSwitchChatroomId: v.optional(v.id('chatroom_rooms')),
        /**
         * Per-machine action stream position, allocated for start, restart, and
         * stop commands. A numbered row is delivered by the stream and excluded
         * from claims.
         */
        seq: v.optional(v.number()),
      }),
      v.object({
        machineId: v.string(),
        command: v.union(machineCommandPayloadValidator, legacyBreakoutMachineCommandValidator),
        createdAt: v.number(),
        deadline: v.number(),
        attemptCount: v.number(),
        status: v.literal('processing'),
        claimedBySessionId: v.string(),
        leaseExpiresAt: v.number(),
        /** Present on a durable, room-wide team-switch stop barrier. */
        teamSwitchChatroomId: v.optional(v.id('chatroom_rooms')),
        /** Per-machine action stream position; see the pending variant. */
        seq: v.optional(v.number()),
      })
    )
  )
    .index('by_machine_status_deadline', ['machineId', 'status', 'deadline'])
    .index('by_status_leaseExpiresAt', ['status', 'leaseExpiresAt'])
    .index('by_deadline', ['deadline'])
    .index('by_team_switch_chatroom_machine', ['teamSwitchChatroomId', 'machineId'])
    .index('by_machine_status_team_switch', ['machineId', 'status', 'teamSwitchChatroomId'])
    // Stream read order for numbered command rows. Rows written before `seq`
    // existed hold an undefined position and stay on the legacy claim path.
    .index('by_machine_seq', ['machineId', 'seq']),

  /**
   * Agent configuration events for workspace daemons — the durable sync of
   * "who runs where and how" (harness, model, workingDir). Written in the same
   * mutation as the role placement for the same `(chatroomId, role)`. Events are
   * not leased or retried: the daemon marks an event processed after applying
   * it to its local agent registry.
   */
  chatroomWorkspaceAgentConfigInbox: defineTable(workspaceAgentConfigInboxEventValidator)
    .index('by_machine_status_createdAt', ['machineId', 'status', 'createdAt'])
    .index('by_chatroom_role', ['chatroomId', 'role'])
    .index('by_machine_chatroom_role', ['machineId', 'chatroomId', 'role'])
    // Exact room + normalized role + directory slot identity. Optional so
    // pre-slot rows stay readable; `ensureWorkspaceAgentConfigInboxEvent` falls
    // back to the bounded role scan for those legacy events.
    .index('by_slotKey', ['slotKey'])
    // Pending rows in stream order, and the cursor read in stream order across
    // both statuses. `seq` is optional, so rows written before the stream
    // existed are excluded from the `seq` range and read by `listLatest`.
    .index('by_machine_status_seq', ['machineId', 'status', 'seq'])
    .index('by_machine_seq', ['machineId', 'seq']),

  /**
   * Per-machine action stream head. One row per machine. The write mutation
   * that appends a stream entry bumps `seq` in the same transaction, so two
   * writes in one mutation get distinct positions and the daemon can apply the
   * stream in strict order. `acknowledgedSeq` is the last position the daemon
   * confirmed applied; it only moves forward.
   */
  chatroom_machineActionSeqHeads: defineTable({
    machineId: v.string(),
    seq: v.number(),
    acknowledgedSeq: v.optional(v.number()),
    updatedAt: v.number(),
  }).index('by_machineId', ['machineId']),

  /**
   * Machine task changes on the per-machine action stream. Each row mirrors
   * one routable active task row for one machine at the shared `seq` position.
   * A reassignment writes a `delete` for the old machine and role and an
   * `upsert` for the new one. `origin` marks the write path so the daemon can
   * ignore its own projection echo (`daemon_projection`).
   */
  chatroom_machineTaskChanges: defineTable({
    machineId: v.string(),
    seq: v.number(),
    chatroomId: v.id('chatroom_rooms'),
    taskId: v.id('chatroom_tasks'),
    role: v.string(),
    op: machineTaskChangeOpValidator,
    task: machineTaskChangeTaskValidator,
    origin: machineTaskChangeOriginValidator,
    createdAt: v.number(),
  })
    .index('by_machine_seq', ['machineId', 'seq'])
    .index('by_taskId', ['taskId'])
    .index('by_machine_createdAt', ['machineId', 'createdAt']),

  /**
   * Pre-aggregated agent restart metrics.
   * Incremented atomically each time an agent starts (via updateSpawnedAgent mutation).
   * Used for efficient hourly-granularity restart tracking.
   *
   * hourBucket: Unix timestamp of the start of the hour (UTC), e.g.:
   *   new Date('2026-03-06T16:00:00Z').getTime() → 1741276800000
   *   Formula: Math.floor(Date.now() / 3_600_000) * 3_600_000
   */
  chatroom_agentRestartMetrics: defineTable({
    // Identity fields
    machineId: v.string(),
    role: v.string(),
    chatroomId: v.id('chatroom_rooms'),
    workingDir: v.string(),
    model: v.string(), // e.g. "anthropic/claude-sonnet-4-6"
    agentType: v.optional(v.string()), // free-form label; optional for backward compat

    // Time bucket (start of the hour in ms UTC)
    hourBucket: v.number(),

    // Metric value (number of agent starts in this bucket)
    count: v.number(),
  })
    // Query: machine + role across all chatrooms, time range (for "all chatrooms" view)
    .index('by_machine_role_hour', ['machineId', 'role', 'hourBucket'])

    // Query: chatroom + role, time range (for "this chatroom" breakdown)
    .index('by_chatroom_role_hour', ['chatroomId', 'role', 'hourBucket'])

    // Query: workspace (machineId+workingDir) + role, time range (for workspace breakdown)
    .index('by_workspace_role_hour', ['machineId', 'workingDir', 'role', 'hourBucket']),

  /**
   * @deprecated Legacy whole-blob aggregate. No code reads or writes it on the git-state path.
   * Rows are only deleted (workspace removal, machine cleanup). Superseded by the per-unit tables
   * in WORKSPACE_GIT_UNIT_TABLE. Kept so existing rows still validate; no migration is run.
   */
  chatroom_workspaceGitState: defineTable({
    // Identity: unique workspace
    machineId: v.string(),
    workingDir: v.string(),

    /** @deprecated Legacy blob field; nothing reads or writes it. */
    status: v.optional(v.union(v.literal('available'), v.literal('not_found'), v.literal('error'))),

    // Branch info (only when status === 'available')
    /** @deprecated Legacy blob field; nothing reads or writes it. */
    branch: v.optional(v.string()),
    /** @deprecated Legacy blob field; nothing reads or writes it. */
    isDirty: v.optional(v.boolean()),

    // Diff summary: git diff HEAD --stat (only when status === 'available')
    /** @deprecated Legacy blob field; nothing reads or writes it. */
    diffStat: v.optional(
      v.object({
        filesChanged: v.number(),
        insertions: v.number(),
        deletions: v.number(),
      })
    ),

    /** @deprecated Use chatroom_workspaceRecentCommits. */
    recentCommits: v.optional(
      v.array(
        v.object({
          sha: v.string(),
          shortSha: v.string(),
          message: v.string(),
          author: v.string(),
          date: v.string(),
        })
      )
    ),
    /** @deprecated Legacy blob field; nothing reads or writes it. */
    hasMoreCommits: v.optional(v.boolean()),

    // Open pull requests for the current branch (only when status === 'available')
    /** @deprecated Legacy blob field; nothing reads or writes it. */
    openPullRequests: v.optional(
      v.array(
        v.object({
          prNumber: v.optional(v.number()), // may be missing in old documents; use number field instead
          number: v.optional(v.number()), // GitHub API field name (aliased to prNumber)
          title: v.string(),
          url: v.string(),
          headRefName: v.string(),
          state: v.string(),
        })
      )
    ),

    // All pull requests (open, closed, merged) for the repository
    /** @deprecated Legacy blob field; nothing reads or writes it. */
    allPullRequests: v.optional(
      v.array(
        v.object({
          prNumber: v.optional(v.number()),
          number: v.optional(v.number()), // GitHub API field name (aliased to prNumber)
          title: v.string(),
          url: v.string(),
          headRefName: v.string(),
          baseRefName: v.optional(v.string()),
          state: v.string(),
          author: v.optional(v.string()),
          createdAt: v.optional(v.string()),
          updatedAt: v.optional(v.string()),
          mergedAt: v.optional(v.union(v.string(), v.null())),
          closedAt: v.optional(v.union(v.string(), v.null())),
          isDraft: v.optional(v.boolean()),
        })
      )
    ),

    // Git remotes (only when status === 'available')
    /** @deprecated Legacy blob field; nothing reads or writes it. */
    remotes: v.optional(
      v.array(
        v.object({
          name: v.string(),
          url: v.string(),
        })
      )
    ),

    // Commits ahead of upstream tracking branch (unpushed)
    /** @deprecated Legacy blob field; nothing reads or writes it. */
    commitsAhead: v.optional(v.number()),
    // Commits on upstream not in HEAD (unpulled)
    /** @deprecated Legacy blob field; nothing reads or writes it. */
    commitsBehind: v.optional(v.number()),

    // Default branch name (e.g. 'main', 'master')
    /** @deprecated Legacy blob field; nothing reads or writes it. */
    defaultBranch: v.optional(v.union(v.string(), v.null())),

    // CI/CD status checks for the current branch head commit
    /** @deprecated Legacy blob field; nothing reads or writes it. */
    headCommitStatus: v.optional(
      v.union(
        v.object({
          state: v.string(),
          checkRuns: v.array(
            v.object({
              name: v.string(),
              status: v.string(),
              conclusion: v.union(v.string(), v.null()),
            })
          ),
          totalCount: v.number(),
        }),
        v.null()
      )
    ),

    // CI/CD status checks for the latest default branch commit
    /** @deprecated Legacy blob field; nothing reads or writes it. */
    defaultBranchStatus: v.optional(
      v.union(
        v.object({
          state: v.string(),
          checkRuns: v.array(
            v.object({
              name: v.string(),
              status: v.string(),
              conclusion: v.union(v.string(), v.null()),
            })
          ),
          totalCount: v.number(),
        }),
        v.null()
      )
    ),

    // Error message (only when status === 'error')
    /** @deprecated Legacy blob field; nothing reads or writes it. */
    errorMessage: v.optional(v.string()),

    // Pipeline mode - 'full' (heartbeat) or 'slim' (observed sync)
    /** @deprecated Legacy blob field; nothing reads or writes it. */
    pipelineMode: v.optional(v.union(v.literal('full'), v.literal('slim'))),

    // Timestamp
    updatedAt: v.number(),
  }).index('by_machine_workingDir', ['machineId', 'workingDir']),

  // ─── Per-unit workspace git state ───────────────────────────────────────────
  // One table per git unit (WORKSPACE_GIT_UNIT_TABLE). These per-unit tables are the canonical
  // git-state store: each row holds one unit for one workspace, keyed by machineId + workingDir,
  // and the git-state path reads and writes only these tables. `chatroom_workspaceGitState` is the
  // legacy blob and is no longer read or written by the git-state path.

  /** Branch of the workspace HEAD. Unit `head`. */
  chatroom_workspaceGitHead: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    status: v.union(v.literal('available'), v.literal('not_found'), v.literal('error')),
    /** Only when status === 'available'. */
    branch: v.optional(v.string()),
    /** Only when status === 'error'. */
    errorMessage: v.optional(v.string()),
    updatedAt: v.number(),
  }).index('by_machine_workingDir', ['machineId', 'workingDir']),

  /** Dirty flag and diff summary of the working tree. Unit `worktree`. */
  chatroom_workspaceGitWorktree: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    isDirty: v.boolean(),
    diffStat: diffStatValidator,
    updatedAt: v.number(),
  }).index('by_machine_workingDir', ['machineId', 'workingDir']),

  /** Commits ahead of and behind the upstream tracking branch. Unit `upstream`. */
  chatroom_workspaceGitUpstream: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    commitsAhead: v.number(),
    commitsBehind: v.number(),
    updatedAt: v.number(),
  }).index('by_machine_workingDir', ['machineId', 'workingDir']),

  /** Git remotes. Unit `remotes`. */
  chatroom_workspaceGitRemotes: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    remotes: v.array(remoteValidator),
    updatedAt: v.number(),
  }).index('by_machine_workingDir', ['machineId', 'workingDir']),

  /** Open pull requests for the current branch. Unit `pullRequests`. */
  chatroom_workspaceGitPullRequests: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    openPullRequests: v.array(openPullRequestValidator),
    updatedAt: v.number(),
  }).index('by_machine_workingDir', ['machineId', 'workingDir']),

  /** CI status checks for the HEAD commit. Unit `checks`. */
  chatroom_workspaceGitChecks: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    headCommitStatus: v.union(commitStatusValidator, v.null()),
    updatedAt: v.number(),
  }).index('by_machine_workingDir', ['machineId', 'workingDir']),

  /**
   * On-demand full diff content for a workspace.
   * Stores the output of `git diff HEAD` (up to 500KB cap).
   * Refreshed when the frontend requests an updated diff.
   */
  chatroom_workspaceFullDiff: defineTable({
    machineId: v.string(),
    workingDir: v.string(),

    // git diff HEAD output (up to 500KB cap)
    diffContent: v.string(),
    truncated: v.boolean(),

    // Stats
    diffStat: v.object({
      filesChanged: v.number(),
      insertions: v.number(),
      deletions: v.number(),
    }),

    updatedAt: v.number(),
  }).index('by_machine_workingDir', ['machineId', 'workingDir']),

  /**
   * Request queue for on-demand workspace operations.
   * The daemon polls this table for pending requests and fulfills them.
   * Supports: full diff, commit detail, load-more commits, PR diff, PR commits,
   * all pull requests, and recent commits.
   */
  chatroom_workspaceDiffRequests: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    requestType: v.union(
      v.literal('full_diff'),
      v.literal('commit_detail'),
      v.literal('more_commits'),
      v.literal('pr_diff'),
      v.literal('pr_action'),
      v.literal('pr_commits'),
      v.literal('all_pull_requests'),
      v.literal('recent_commits')
    ),
    // For commit_detail requests
    sha: v.optional(v.string()),
    // For more_commits requests
    offset: v.optional(v.number()),
    // For pr_diff requests
    baseBranch: v.optional(v.string()),
    // For pr_action requests
    prAction: v.optional(
      v.union(v.literal('merge_squash'), v.literal('merge_no_squash'), v.literal('close'))
    ),
    prNumber: v.optional(v.number()),
    // Request status
    status: v.union(
      v.literal('pending'),
      v.literal('processing'),
      v.literal('done'),
      v.literal('error')
    ),
    requestedAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_machine_status', ['machineId', 'status'])
    .index('by_machine_workingDir_status', ['machineId', 'workingDir', 'status'])
    .index('by_machine_workingDir_type', ['machineId', 'workingDir', 'requestType'])
    // Tight index for idempotency checks that only need (machine, workingDir, type, status).
    // Covers requestAllPullRequests and requestRecentCommits without a filter scan.
    .index('by_machine_workingDir_type_status', [
      'machineId',
      'workingDir',
      'requestType',
      'status',
    ])
    // Tight index for the requestPRDiff idempotency check: a single point-lookup
    // for `(machineId, workingDir, requestType='pr_diff', prNumber, status='pending')`
    // - every equality is index-covered, no scan.
    .index('by_machine_workingDir_type_pr_status', [
      'machineId',
      'workingDir',
      'requestType',
      'prNumber',
      'status',
    ]),

  /**
   * Stored PR diff content (diff between base branch and HEAD).
   * Populated by the daemon after a `pr_diff` request is fulfilled.
   * Keyed by machineId + workingDir + prNumber so each PR has its own cache row.
   *
   * `prNumber` is `v.optional` for backward compatibility with documents written
   * before the per-PR cache (PR #427) shipped - such rows are effectively orphaned
   * (they won't match any indexed lookup) and the daemon repopulates with prNumber
   * on the next request.
   */
  chatroom_workspacePRDiffs: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    baseBranch: v.string(),
    prNumber: v.optional(v.number()),
    diffContent: v.string(),
    truncated: v.boolean(),
    diffStat: v.object({
      filesChanged: v.number(),
      insertions: v.number(),
      deletions: v.number(),
    }),
    updatedAt: v.number(),
  })
    .index('by_machine_workingDir', ['machineId', 'workingDir'])
    .index('by_machine_workingDir_prNumber', ['machineId', 'workingDir', 'prNumber']),

  /**
   * Cached list of commits for a specific PR.
   * Populated by the daemon after a `pr_commits` request is fulfilled.
   * Keyed by machineId + workingDir + prNumber.
   */
  chatroom_workspacePRCommits: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    prNumber: v.number(),
    commits: v.array(
      v.object({
        sha: v.string(),
        shortSha: v.string(),
        message: v.string(),
        body: v.optional(v.string()),
        author: v.string(),
        date: v.string(),
      })
    ),
    updatedAt: v.number(),
  }).index('by_machine_workingDir_prNumber', ['machineId', 'workingDir', 'prNumber']),

  /**
   * Cached list of all pull requests for a workspace.
   * Populated by the daemon after an `all_pull_requests` request is fulfilled.
   * Keyed by machineId + workingDir.
   */
  chatroom_workspaceAllPullRequests: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    pullRequests: v.array(
      v.object({
        prNumber: v.optional(v.number()),
        number: v.optional(v.number()),
        title: v.string(),
        url: v.string(),
        headRefName: v.string(),
        baseRefName: v.optional(v.string()),
        state: v.string(),
        author: v.optional(v.string()),
        createdAt: v.optional(v.string()),
        updatedAt: v.optional(v.string()),
        mergedAt: v.optional(v.union(v.string(), v.null())),
        closedAt: v.optional(v.union(v.string(), v.null())),
        isDraft: v.optional(v.boolean()),
      })
    ),
    updatedAt: v.number(),
  }).index('by_machine_workingDir', ['machineId', 'workingDir']),

  /**
   * Cached recent commits for a workspace.
   * Populated by the daemon after a `recent_commits` request is fulfilled.
   * Keyed by machineId + workingDir.
   */
  chatroom_workspaceRecentCommits: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    commits: v.array(
      v.object({
        sha: v.string(),
        shortSha: v.string(),
        message: v.string(),
        body: v.optional(v.string()),
        author: v.string(),
        date: v.string(),
      })
    ),
    hasMoreCommits: v.boolean(),
    updatedAt: v.number(),
  }).index('by_machine_workingDir', ['machineId', 'workingDir']),

  /**
   * Per-commit diff content fetched on demand.
   * Stores the output of `git show <sha>` (up to 500KB cap).
   * Keyed by machineId + workingDir + sha.
   */
  chatroom_workspaceCommitDetail: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    sha: v.string(),

    // Discriminated union status
    status: v.union(
      v.literal('available'),
      v.literal('too_large'),
      v.literal('error'),
      v.literal('not_found')
    ),

    // Only when status === 'available'
    diffContent: v.optional(v.string()),
    truncated: v.optional(v.boolean()),
    diffStat: v.optional(
      v.object({
        filesChanged: v.number(),
        insertions: v.number(),
        deletions: v.number(),
      })
    ),

    // Commit metadata (available when status === 'available' or 'too_large')
    message: v.optional(v.string()),
    author: v.optional(v.string()),
    date: v.optional(v.string()),

    // Only when status === 'error'
    errorMessage: v.optional(v.string()),

    updatedAt: v.number(),
  }).index('by_machine_workingDir_sha', ['machineId', 'workingDir', 'sha']),

  // ─── Workspace Registry ──────────────────────────────────────────────────────
  // Persistent record of workspaces (machine + working directory pairs) where
  // agents operate. These rows persist daemon-observed capability data.
  // independently of agent lifecycle.
  // Identity and configuration only. Read by machine-level list subscriptions; never add high-frequency fields.
  chatroom_workspaces: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    machineId: v.string(),
    workingDir: v.string(),
    hostname: v.string(),
    registeredAt: v.number(),
    registeredBy: v.string(), // role that first registered this workspace
    removedAt: v.optional(v.number()), // soft delete timestamp
    /** Opt-in file-tree sync; absent or undefined means disabled. */
    fileTreeSyncEnabled: v.optional(v.boolean()),
    /** @deprecated Breakout rooms were removed. Present only on old documents; the purge migration unsets it. Remove after the cleanup release. */
    scope: v.optional(v.literal('breakout')),
  })
    .index('by_chatroom', ['chatroomId'])
    .index('by_machine', ['machineId'])
    .index('by_machine_workingDir', ['machineId', 'workingDir'])
    .index('by_machine_removedAt', ['machineId', 'removedAt'])
    .index('by_chatroom_machine_workingDir', ['chatroomId', 'machineId', 'workingDir']),

  // The workspace selected as the primary workspace for a chatroom.
  // This is UI/application state, not a daemon or machine liveness signal.
  chatroom_primaryWorkspaces: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    workspaceId: v.id('chatroom_workspaces'),
    updatedAt: v.number(),
  }).index('by_chatroom', ['chatroomId']),

  // ─── Workspace File Tree ─────────────────────────────────────────────────────
  // Stores file tree snapshots and on-demand file content per workspace.

  /**
   * @deprecated V1 file tree (plain treeJson). Superseded by chatroom_workspaceFileTreeV2 (small repos)
   * and V3 shard/manifest tables (large repos). Table retained for existing data; do not use in new code.
   */
  chatroom_workspaceFileTree: defineTable({
    machineId: v.string(),
    workingDir: v.string(),

    // JSON blob of FileTree (entries array + metadata)
    treeJson: v.string(),

    // Hash of treeJson for server-side dedup (skips write if unchanged)
    treeHash: v.optional(v.string()),

    // When the tree was last scanned
    scannedAt: v.number(),
  }).index('by_machine_workingDir', ['machineId', 'workingDir']),

  /**
   * On-demand file content cache.
   * Stores content for individual files fetched by the frontend.
   * Content capped at 500KB per file.
   */
  chatroom_workspaceFileContent: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    filePath: v.string(),

    // File content (max 500KB)
    content: v.string(),
    encoding: v.string(), // 'utf8'
    truncated: v.boolean(),

    // When the content was fetched
    fetchedAt: v.number(),
  }).index('by_machine_workingDir_path', ['machineId', 'workingDir', 'filePath']),

  /**
   * Pending file content requests.
   * Frontend creates requests; daemon polls and fulfills them.
   */
  chatroom_workspaceFileContentRequests: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    filePath: v.string(),

    status: v.union(
      v.literal('pending'),
      v.literal('processing'),
      v.literal('done'),
      v.literal('error')
    ),
    requestedAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_machine_status', ['machineId', 'status'])
    .index('by_machine_workingDir_path', ['machineId', 'workingDir', 'filePath']),

  /**
   * Pending file write requests.
   * Frontend creates requests; daemon fulfills by writing to disk.
   */
  chatroom_workspaceFileWriteRequests: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    filePath: v.string(),
    operation: v.union(
      v.literal('create'),
      v.literal('update'),
      v.literal('delete'),
      v.literal('rename'),
      v.literal('mkdir')
    ),
    /** gzip base64 content — required for create/update without storageId */
    data: v.optional(
      v.object({
        compression: v.literal('gzip'),
        content: v.string(),
      })
    ),
    /** Convex File Storage blob — transient transit for binary/large uploads */
    storageId: v.optional(v.id('_storage')),
    /** Destination path — required for rename */
    targetFilePath: v.optional(v.string()),
    status: v.union(
      v.literal('pending'),
      v.literal('processing'),
      v.literal('done'),
      v.literal('error')
    ),
    /** Monotonic revision; increments when a pending request is superseded. */
    revision: v.optional(v.number()),
    claimedAt: v.optional(v.number()),
    uploadKind: v.optional(v.literal('chatAttachment')),
    errorMessage: v.optional(v.string()),
    requestedAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_machine_status', ['machineId', 'status'])
    .index('by_machine_workingDir_path', ['machineId', 'workingDir', 'filePath']),

  /**
   * Requests to ensure daemon-side incremental file-tree synchronization.
   * A forced request asks the daemon to reconcile its persisted cache.
   */
  chatroom_workspaceFileTreeRequests: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    status: v.string(), // 'pending' | 'done'
    /** Explicit recovery request; daemon reconciles its cache before fulfilling. */
    force: v.optional(v.boolean()),
    requestedAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_machine_status', ['machineId', 'status'])
    .index('by_machine_workingDir', ['machineId', 'workingDir']),

  /**
   * Active UI watches per workspace working directory (aggregated across clients).
   * Daemon coordinators run only while watchCount > 0.
   */
  chatroom_workspaceFileTreeWatches: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    watchCount: v.number(),
    /** Lease deadline; daemon pushes only while the lease is valid. */
    expiresAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index('by_machine_workingDir', ['machineId', 'workingDir']),

  /**
   * Pending requests to stop daemon-side file-tree coordinators when watches end.
   */
  chatroom_workspaceFileTreeReleaseRequests: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    status: v.string(), // 'pending' | 'done'
    requestedAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_machine_status', ['machineId', 'status'])
    .index('by_machine_workingDir', ['machineId', 'workingDir']),

  /** Monotonic wake-up revision for machine file-tree release queue changes. */
  chatroom_machineFileTreeReleaseHeads: defineTable({
    machineId: v.string(),
    revision: v.number(),
    updatedAt: v.number(),
  }).index('by_machineId', ['machineId']),

  // ─── Structured Workflows (DEPRECATED) ─────────────────────────────────────
  // DAG workflow feature removed. Tables retained for deployment/data compatibility.
  // Do not write new rows; drop after a one-time data cleanup migration.

  /** @deprecated Workflow definitions — feature removed; table retained for existing data. */
  chatroom_workflows: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    workflowKey: v.string(), // User-provided unique key within chatroom
    status: v.union(
      v.literal('draft'), // Created but not yet started
      v.literal('active'), // In progress - steps are being executed
      v.literal('completed'), // All steps completed or cancelled
      v.literal('cancelled') // Manually exited early
    ),
    createdBy: v.string(), // Role that created the workflow
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
    cancelledAt: v.optional(v.number()),
    cancelReason: v.optional(v.string()),
  })
    .index('by_chatroom', ['chatroomId'])
    .index('by_chatroom_workflowKey', ['chatroomId', 'workflowKey'])
    .index('by_chatroom_status', ['chatroomId', 'status']),

  /** @deprecated Workflow steps — feature removed; table retained for existing data. */
  chatroom_workflow_steps: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    workflowId: v.id('chatroom_workflows'),
    stepKey: v.string(), // User-provided unique key within workflow
    description: v.string(), // Short plain text description
    status: v.union(
      v.literal('pending'), // Waiting for dependencies
      v.literal('in_progress'), // Dependencies met, work in progress
      v.literal('completed'), // Step finished successfully
      v.literal('cancelled') // Step cancelled
    ),
    assigneeRole: v.optional(v.string()), // Role assigned to this step
    dependsOn: v.array(v.string()), // stepKeys this step depends on (DAG edges)
    order: v.number(), // Display order
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
    cancelledAt: v.optional(v.number()),
    cancelReason: v.optional(v.string()),
    specification: v.optional(
      v.object({
        goal: v.string(),
        requirements: v.string(),
        warnings: v.optional(v.string()),
        skills: v.optional(v.string()),
      })
    ),
  })
    .index('by_workflow', ['workflowId'])
    .index('by_workflow_stepKey', ['workflowId', 'stepKey'])
    .index('by_chatroom', ['chatroomId']),

  /** Chat platform integrations (e.g. Telegram, Slack) linked to a chatroom. */
  chatroom_integrations: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    /** Platform identifier (e.g. "telegram", "slack") */
    platform: v.string(),
    /** Optional human/agent-facing label. Trimmed, non-empty, ≤80 chars when present. Not unique. */
    name: v.optional(v.string()),
    /** Optional purpose/context for choosing this integration. Trimmed, non-empty, ≤500 chars when present. */
    description: v.optional(v.string()),
    /** Platform-specific configuration (bot token, chat ID, etc.) */
    config: v.object({
      /** Bot token or API key - sensitive, stored encrypted at rest by Convex */
      botToken: v.optional(v.string()),
      /** Platform-specific chat/channel ID to bridge */
      chatId: v.optional(v.string()),
      /** Optional webhook URL */
      webhookUrl: v.optional(v.string()),
      /** Webhook secret for verifying inbound requests from Telegram */
      webhookSecret: v.optional(v.string()),
    }),
    /** Whether the integration is currently active */
    enabled: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_chatroom', ['chatroomId'])
    .index('by_chatroom_platform', ['chatroomId', 'platform']),

  /**
   * Scheduled prompts that fire as user messages on interval/daily/one-time schedules.
   *
   * Trigger projection: `isRunnable` + `nextRunAt` (indexed). `nextRunAt` is the only
   * field the cron queries. One-time rows transition to a terminal `disabledReason`
   * (`completed` / `failed`) after firing and are never re-armed.
   *
   * `taskEnvelope` is the per-prompt delivery policy applied at fire time; it is
   * edited only through `scheduledPrompts.updatePolicy`.
   */
  chatroom_scheduledPrompts: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    name: v.optional(v.string()),
    prompt: v.string(),
    scheduleKind: v.union(v.literal('interval'), v.literal('daily'), v.literal('once')),
    intervalMinutes: v.optional(v.number()),
    hourUTC: v.optional(v.number()),
    minuteUTC: v.optional(v.number()),
    /** once only: absolute UTC epoch ms chosen by the user. Configuration — never indexed; nextRunAt is the trigger projection. */
    runAt: v.optional(v.number()),
    /** undefined = live. 'completed' | 'failed' are terminal states of a once row (never re-armable). */
    disabledReason: v.optional(
      v.union(v.literal('user'), v.literal('archive'), v.literal('completed'), v.literal('failed'))
    ),
    isRunnable: v.boolean(),
    nextRunAt: v.optional(v.number()),
    lastRunAt: v.optional(v.number()),
    /** Delivery policy snapshot applied when the prompt fires. Absent on legacy rows = code + new session. Edited only via scheduledPrompts.updatePolicy. */
    taskEnvelope: v.optional(taskEnvelopeV1Validator),
    createdBy: v.id('users'),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_chatroom', ['chatroomId'])
    .index('by_isRunnable_nextRunAt', ['isRunnable', 'nextRunAt'])
    .index('by_chatroom_isRunnable_nextRunAt', ['chatroomId', 'isRunnable', 'nextRunAt']),

  // ─── Command Runner ─────────────────────────────────────────────────────────
  // Synced commands discovered from package.json scripts and turbo.json tasks.

  /**
   * Available commands discovered from workspace package.json/turbo.json.
   * Synced by the daemon during heartbeat.
   */
  chatroom_runnableCommands: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    name: v.string(),
    script: v.string(),
    source: v.union(
      v.literal('package.json'),
      v.literal('turbo.json'),
      v.literal('deno.json'),
      v.literal('Makefile')
    ),
    /** Relative workspace path (e.g., '.', 'apps/webapp', 'packages/cli') @deprecated Use subWorkspace instead */
    workspace: v.optional(v.string()),
    /** Relative sub-workspace path within the monorepo (e.g., '.', 'apps/webapp', 'packages/cli') */
    subWorkspace: v.optional(
      v.object({
        /** Ecosystem type (e.g., "npm", "cargo", "go") */
        type: v.string(),
        /** Relative path from workspace root to the sub-package directory */
        path: v.string(),
        /** Package name from package manager (e.g., "@workspace/webapp") */
        name: v.string(),
      })
    ),
    syncedAt: v.number(),
  }).index('by_machine_workingDir', ['machineId', 'workingDir']),

  /**
   * V2 command execution runs — metadata only. Live tail in chatroom_commandRunTailsV2.
   * Terminal output in chatroom_commandOutputV2 (gzip-only).
   */
  chatroom_commandRunsV2: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    commandName: v.string(),
    script: v.string(),
    status: v.union(
      v.literal('pending'),
      v.literal('running'),
      v.literal('completed'),
      v.literal('failed'),
      v.literal('stopped'),
      v.literal('killed')
    ),
    /**
     * Why the run was terminated. Set on terminal states:
     *   'replaced'    — superseded by a re-run of the same command
     *   'user-stop'   — stopped explicitly by the user via stopCommand
     *   'timeout-24h' — soft 24-hour timeout expired
     *   'crash'       — daemon crash/restart detected
     */
    terminationReason: v.optional(v.string()),
    pid: v.optional(v.number()),
    startedAt: v.number(),
    completedAt: v.optional(v.number()),
    exitCode: v.optional(v.number()),
    requestedBy: v.id('users'),
    /** Refcount of UI surfaces watching live logs; daemon syncs tail only when > 0 */
    logObserverCount: v.optional(v.number()),
    /** Webapp requested one-shot full log flush from daemon temp file */
    pendingFullOutputSync: v.optional(v.boolean()),
  })
    .index('by_machine_workingDir', ['machineId', 'workingDir'])
    .index('by_machine_workingDir_status', ['machineId', 'workingDir', 'status'])
    .index('by_machineId_status', ['machineId', 'status'])
    .index('by_machineId_logObserverCount', ['machineId', 'logObserverCount'])
    .index('by_machineId_pendingFullOutputSync', ['machineId', 'pendingFullOutputSync'])
    .index('by_status', ['status']),

  /**
   * V2 live tail for active command runs — isolated from run metadata.
   * Deleted when run completes or via cleanup.
   */
  chatroom_commandRunTailsV2: defineTable({
    runId: v.id('chatroom_commandRunsV2'),
    machineId: v.string(),
    compression: v.literal('gzip'),
    content: v.string(),
    byteLength: v.number(),
    totalBytesWritten: v.number(),
    updatedAt: v.number(),
    lineCount: v.number(),
  }).index('by_runId', ['runId']),

  /**
   * V2 buffered output chunks — gzip-only (base64). Written on termination / full sync.
   */
  chatroom_commandOutputV2: defineTable({
    runId: v.id('chatroom_commandRunsV2'),
    compression: v.literal('gzip'),
    content: v.string(),
    chunkIndex: v.number(),
    timestamp: v.number(),
  }).index('by_runId_chunkIndex', ['runId', 'chunkIndex']),

  // ═══════════════════════════════════════════════════════════════════════════════
  // V2 Workspace Tables - Compressed-Only
  // ═══════════════════════════════════════════════════════════════════════════════
  // Active file tree: chatroom_workspaceFileTreeV2, V3 shard/manifest tables,
  // chatroom_workspaceFileTreeRequests.
  // Deprecated (unified file tree supersedes): dir listing + file search tables below.
  // All `data` fields are base64-encoded gzip - no optional raw/compressed split.
  // v1 tables are preserved for migration but should not be used in new code.
  // ═══════════════════════════════════════════════════════════════════════════════

  /**
   * V2 workspace file tree — compressed single-blob fast path for small repos (≤10k entries).
   * Legacy fast-path: retained for small workspaces; large repos use V3 sharded tables.
   * `data` is always a base64-encoded gzip of the FileTree JSON.
   * `dataHash` is used for server-side dedup (skip write if unchanged).
   */
  chatroom_workspaceFileTreeV2: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    /** Compressed data object: base64-encoded gzip of FileTree JSON. */
    data: v.union(
      v.string(), // Legacy: plain base64 string (to be migrated)
      v.object({
        compression: v.literal('gzip'),
        /** Base64-encoded compressed content. */
        content: v.string(),
      })
    ),
    /** Hash of the uncompressed data for server-side dedup. */
    dataHash: v.string(),
    /** When the tree was last scanned. */
    scannedAt: v.number(),
  }).index('by_machine_workingDir', ['machineId', 'workingDir']),

  /**
   * V3 sharded file tree — one row per shard per sync generation.
   * Used for large repos exceeding single-blob V2 limits.
   */
  chatroom_workspaceFileTreeShardV3: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    /** Partition key, e.g. "__root__", "src", "packages/cli". */
    shardId: v.string(),
    /** UUID tying shards from one daemon scan together. */
    syncGeneration: v.string(),
    data: v.object({
      compression: v.literal('gzip'),
      content: v.string(),
    }),
    dataHash: v.string(),
    scannedAt: v.number(),
    entryCount: v.number(),
  })
    .index('by_machine_workingDir_syncGeneration', ['machineId', 'workingDir', 'syncGeneration'])
    .index('by_machine_workingDir_syncGeneration_shardId', [
      'machineId',
      'workingDir',
      'syncGeneration',
      'shardId',
    ]),

  /**
   * V3 file tree manifest — one row per workspace (latest sync).
   * Daemon sets complete=true after all shards land.
   */
  chatroom_workspaceFileTreeManifestV3: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    syncGeneration: v.string(),
    shardIds: v.array(v.string()),
    totalEntryCount: v.number(),
    complete: v.boolean(),
    scannedAt: v.number(),
  }).index('by_machine_workingDir', ['machineId', 'workingDir']),

  /**
   * Revision associated with the latest durable V2/V3 file-tree snapshot.
   * The payload remains in the compatibility tables above so old readers keep
   * working while incremental readers use this row as their starting point.
   */
  chatroom_workspaceFileTreeCheckpointV2: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    revision: v.number(),
    strategyId: v.union(v.literal('blob'), v.literal('sharded')),
    /** V2 dataHash or V3 syncGeneration, used to verify the snapshot before publishing. */
    snapshotId: v.string(),
    publishedAt: v.number(),
  }).index('by_machine_workingDir', ['machineId', 'workingDir']),

  /**
   * Append-only, ordered file-tree changes after a checkpoint. operationId and
   * createdAt on the delta row are optional — the receipt table keeps them.
   */
  chatroom_workspaceFileTreeDelta: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    operationId: v.optional(v.string()),
    baseRevision: v.number(),
    revision: v.number(),
    operations: v.array(storedFileTreeDeltaOperationValidator),
    createdAt: v.optional(v.number()),
  })
    .index('by_machine_workingDir_revision', ['machineId', 'workingDir', 'revision'])
    .index('by_machine_workingDir_operationId', ['machineId', 'workingDir', 'operationId']),

  /**
   * Compact idempotency receipts survive delta compaction, so retrying an old
   * operationId can never recreate a change after its payload has been pruned.
   */
  chatroom_workspaceFileTreeDeltaOperation: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    operationId: v.string(),
    revision: v.number(),
    createdAt: v.number(),
  }).index('by_machine_workingDir_operationId', ['machineId', 'workingDir', 'operationId']),

  /**
   * @deprecated Superseded by unified file tree (V2/V3). Table retained for existing data; do not use in new code.
   */
  chatroom_workspaceDirListingV2: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    /** Relative directory path; empty string = workspace root. */
    dirPath: v.string(),
    data: v.union(
      v.string(),
      v.object({
        compression: v.literal('gzip'),
        content: v.string(),
      })
    ),
    dataHash: v.string(),
    scannedAt: v.number(),
    truncated: v.boolean(),
    totalCount: v.number(),
  }).index('by_machine_workingDir_dirPath', ['machineId', 'workingDir', 'dirPath']),

  /**
   * @deprecated Superseded by unified file tree (V2/V3). Table retained for existing data; do not use in new code.
   */
  chatroom_workspaceDirListingRequests: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    dirPath: v.string(),
    status: v.union(v.literal('pending'), v.literal('done')),
    requestedAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_machine_status', ['machineId', 'status'])
    .index('by_machine_workingDir_dirPath', ['machineId', 'workingDir', 'dirPath']),

  /**
   * @deprecated Superseded by unified file tree (V2/V3). Table retained for existing data; do not use in new code.
   */
  chatroom_workspaceDirListingWatch: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    /** Refcount of mounted explorer surfaces for this workspace. */
    observerCount: v.number(),
    /** Hot dir paths to refresh on external FS events; includes '' for root. */
    activeDirPaths: v.array(v.string()),
    updatedAt: v.number(),
  })
    .index('by_machine_workingDir', ['machineId', 'workingDir'])
    .index('by_machineId_observerCount', ['machineId', 'observerCount']),

  /**
   * @deprecated Superseded by unified file tree (V2/V3). Table retained for existing data; do not use in new code.
   */
  chatroom_workspaceFileSearchV2: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    query: v.string(),
    data: v.union(
      v.string(),
      v.object({
        compression: v.literal('gzip'),
        content: v.string(),
      })
    ),
    dataHash: v.string(),
    scannedAt: v.number(),
    truncated: v.boolean(),
    totalCount: v.number(),
  }).index('by_machine_workingDir_query', ['machineId', 'workingDir', 'query']),

  /**
   * @deprecated Superseded by unified file tree (V2/V3). Table retained for existing data; do not use in new code.
   */
  chatroom_workspaceFileSearchRequests: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    query: v.string(),
    status: v.union(v.literal('pending'), v.literal('done')),
    requestedAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_machine_status', ['machineId', 'status'])
    .index('by_machine_workingDir_query', ['machineId', 'workingDir', 'query']),

  /**
   * V2 workspace full diff - compressed only.
   * `data` is a discriminated union object containing compression format and content.
   */
  chatroom_workspaceFullDiffV2: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    /** Compressed data object: base64-encoded gzip of the diff content. */
    data: v.union(
      v.string(), // Legacy: plain base64 string (to be migrated)
      v.object({
        compression: v.literal('gzip'),
        /** Base64-encoded compressed content. */
        content: v.string(),
      })
    ),
    truncated: v.boolean(),
    diffStat: v.object({
      filesChanged: v.number(),
      insertions: v.number(),
      deletions: v.number(),
    }),
    updatedAt: v.number(),
  }).index('by_machine_workingDir', ['machineId', 'workingDir']),

  /**
   * V2 workspace commit detail - compressed only.
   * Uses discriminated status field. `data` (compressed object)
   * is only present when status === 'available'.
   */
  chatroom_workspaceCommitDetailV2: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    sha: v.string(),
    updatedAt: v.number(),
    status: v.union(
      v.literal('available'),
      v.literal('too_large'),
      v.literal('error'),
      v.literal('not_found')
    ),
    /** Compressed data object. Present only when status === 'available'. */
    data: v.optional(
      v.union(
        v.string(), // Legacy: plain base64 string (to be migrated)
        v.object({
          compression: v.literal('gzip'),
          /** Base64-encoded compressed content. */
          content: v.string(),
        })
      )
    ),
    truncated: v.optional(v.boolean()),
    diffStat: v.optional(
      v.object({
        filesChanged: v.number(),
        insertions: v.number(),
        deletions: v.number(),
      })
    ),
    message: v.optional(v.string()),
    body: v.optional(v.string()),
    author: v.optional(v.string()),
    date: v.optional(v.string()),
    /** Present only when status === 'error'. */
    errorMessage: v.optional(v.string()),
  }).index('by_machine_workingDir_sha', ['machineId', 'workingDir', 'sha']),

  /**
   * V2 workspace file content - compressed only.
   * `data` is a discriminated union object containing compression format and content.
   */
  chatroom_workspaceFileContentV2: defineTable({
    machineId: v.string(),
    workingDir: v.string(),
    filePath: v.string(),
    /** Compressed data object: base64-encoded gzip of the file content. */
    data: v.object({
      compression: v.literal('gzip'),
      /** Base64-encoded compressed content. */
      content: v.string(),
    }),
    encoding: v.string(), // 'utf8'
    truncated: v.boolean(),
    /** When the content was fetched. */
    fetchedAt: v.number(),
  }).index('by_machine_workingDir_path', ['machineId', 'workingDir', 'filePath']),

  // ─── Saved Commands ──────────────────────────────────────────────────────────
  /**
   * Per-user history of standing-instruction prompts for reuse across chatrooms.
   * Ranked by useCount (frequency). contentKey is the trimmed content used for dedup.
   */
  chatroom_standingInstructionHistory: defineTable({
    userId: v.id('users'),
    content: v.string(),
    contentKey: v.string(),
    title: v.optional(v.string()),
    useCount: v.number(),
    lastUsedAt: v.number(),
    createdAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_contentKey', ['userId', 'contentKey']),

  // Custom prompt templates that users can save and execute via the command palette.

  /**
   * Saved custom commands (prompt templates) for a chatroom.
   * Users create these via the command palette (Cmd+Shift+P) and can execute them
   * to send pre-defined prompts as messages.
   *
   * Scope semantics:
   * - scope='chatroom' → chatroomId set, ownerId unset (visible in that chatroom only)
   * - scope='user'     → ownerId set, chatroomId unset (visible in all user's chatrooms)
   *
   * Listing for a chatroom: chatroom-scoped commands for that chatroom ∪ user-scoped
   * commands for the current user, sorted by name.
   */
  chatroom_savedCommands: defineTable(
    v.object({
      type: v.literal('prompt'),
      scope: v.union(v.literal('user'), v.literal('chatroom')),
      chatroomId: v.optional(v.id('chatroom_rooms')),
      ownerId: v.optional(v.id('users')),
      name: v.string(),
      prompt: v.string(),
      createdBy: v.string(),
      createdAt: v.number(),
      updatedAt: v.number(),
    })
  )
    .index('by_chatroom', ['chatroomId'])
    .index('by_ownerId', ['ownerId'])
    .index('by_chatroom_scope', ['chatroomId', 'scope'])
    .index('by_ownerId_scope', ['ownerId', 'scope']),

  /**
   * Chatroom-specific skill customizations that override a skill's default system prompt.
   * When `isEnabled` is true, the content replaces the default prompt for
   * the given `type` in the owning chatroom.
   */
  chatroom_skillCustomizations: defineTable(
    v.union(
      v.object({
        type: v.literal('development_workflow'),
        chatroomId: v.id('chatroom_rooms'),
        ownerId: v.id('users'),
        name: v.string(),
        content: v.string(),
        isEnabled: v.boolean(),
        sourceChatroomId: v.optional(v.id('chatroom_rooms')),
        sourceCustomizationId: v.optional(v.id('chatroom_skillCustomizations')),
        createdAt: v.number(),
        updatedAt: v.number(),
      })
    )
  )
    .index('by_chatroomId', ['chatroomId'])
    .index('by_chatroomId_type', ['chatroomId', 'type'])
    .index('by_sourceCustomizationId', ['sourceCustomizationId']),

  chatroom_skillActivations: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    role: v.string(),
    skillId: v.string(),
    name: v.string(),
    description: v.string(),
    prompt: v.string(),
    activatedAt: v.number(),
  })
    .index('by_chatroomId_role', ['chatroomId', 'role'])
    .index('by_chatroomId_role_skillId', ['chatroomId', 'role', 'skillId']),

  /**
   * Chatroom observation tracking for event-driven daemon sync.
   * Frontend sends heartbeats to keep a chatroom "observed"; daemon subscribes
   * to observed chatrooms to sync only their workspaces.
   * `lastRefreshedAt` is set explicitly by the frontend on focus/git-panel-open
   * to trigger an immediate sync instead of waiting for the safety poll.
   */
  chatroom_observation: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    lastObservedAt: v.number(),
    lastRefreshedAt: v.optional(v.number()),
  })
    .index('by_chatroomId', ['chatroomId'])
    .index('by_lastObservedAt', ['lastObservedAt']),

  /** Per-machine/chatroom observation projection; recency remains query-time. */
  chatroom_machineObservedWorkspaceViews: defineTable({
    machineId: v.string(),
    chatroomId: v.id('chatroom_rooms'),
    lastObservedAt: v.number(),
    workingDirs: v.array(v.string()),
  })
    .index('by_machineId', ['machineId'])
    .index('by_machineId_chatroomId', ['machineId', 'chatroomId']),

  /**
   * Agentic queries — user-submitted search/ask requests that spawn harness sessions.
   * Each query produces turns (user question + agent response) stored in chatroom_agenticQueryTurns.
   */
  chatroom_agenticQueries: defineTable({
    workspaceId: v.id('chatroom_workspaces'),
    status: v.union(
      v.literal('draft'),
      v.literal('pending'),
      v.literal('running'),
      v.literal('complete'),
      v.literal('failed')
    ),
    mode: v.union(v.literal('search'), v.literal('ask')),
    title: v.string(),
    activeRunId: v.optional(v.id('chatroom_agenticQueryRuns')),
    createdBy: v.id('users'),
    createdAt: v.number(),
    lastActiveAt: v.number(),
    summary: v.optional(v.string()),
  })
    .index('by_workspace', ['workspaceId'])
    .index('by_workspace_status', ['workspaceId', 'status'])
    .index('by_lastActiveAt', ['lastActiveAt']),

  /**
   * Individual turns within an agentic query — user prompt followed by agent response body.
   * seq is monotonically increasing per query.
   */
  chatroom_agenticQueryTurns: defineTable({
    agenticQueryId: v.id('chatroom_agenticQueries'),
    seq: v.number(),
    userMessage: v.string(),
    assistantResponse: v.optional(v.string()),
    structuredResult: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index('by_agenticQueryId', ['agenticQueryId'])
    .index('by_agenticQueryId_seq', ['agenticQueryId', 'seq']),

  /**
   * One SDK harness execution per agentic query submit/follow-up.
   * Owned exclusively by agentic query.
   */
  chatroom_agenticQueryRuns: defineTable({
    agenticQueryId: v.id('chatroom_agenticQueries'),
    /** Domain turn seq in chatroom_agenticQueryTurns that this run serves. */
    turnSeq: v.number(),
    workspaceId: v.id('chatroom_workspaces'),
    status: v.union(
      v.literal('pending'),
      v.literal('spawning'),
      v.literal('active'),
      v.literal('idle'),
      v.literal('closed'),
      v.literal('failed')
    ),
    createdBy: v.id('users'),
    createdAt: v.number(),
    lastActiveAt: v.number(),
    lastProcessedTurnSeq: v.optional(v.number()),
    isGenerating: v.optional(v.boolean()),
    type: v.literal('opencode'),
    opencode: v.object({
      harnessName: v.string(),
      opencodeSessionId: v.optional(v.string()),
      sessionTitle: v.optional(v.string()),
      lastUsedConfig: v.object({
        agent: v.string(),
        model: v.optional(v.object({ providerID: v.string(), modelID: v.string() })),
        system: v.optional(v.string()),
        tools: v.optional(v.record(v.string(), v.boolean())),
      }),
    }),
  })
    .index('by_agenticQueryId', ['agenticQueryId'])
    .index('by_workspace_status', ['workspaceId', 'status']),

  /**
   * Daemon turn store for an agentic query run (user envelope + assistant response).
   */
  chatroom_agenticQueryRunTurns: defineTable({
    runId: v.id('chatroom_agenticQueryRuns'),
    turnSeq: v.number(),
    role: v.union(v.literal('user'), v.literal('assistant')),
    status: v.union(
      v.literal('pending'),
      v.literal('streaming'),
      v.literal('complete'),
      v.literal('failed')
    ),
    messageId: v.optional(v.string()),
    textContent: v.string(),
    reasoningContent: v.string(),
    startedAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index('by_run_turnSeq', ['runId', 'turnSeq'])
    .index('by_run_status', ['runId', 'status'])
    .index('by_messageId', ['messageId'])
    .index('by_status_completedAt', ['status', 'completedAt']),

  /**
   * Ephemeral streaming chunks for an agentic query run.
   */
  chatroom_agenticQueryRunMessages: defineTable({
    runId: v.id('chatroom_agenticQueryRuns'),
    role: v.union(v.literal('user'), v.literal('assistant')),
    content: v.string(),
    timestamp: v.number(),
    messageId: v.optional(v.string()),
    partType: v.optional(v.union(v.literal('text'), v.literal('reasoning'))),
  })
    .index('by_run', ['runId'])
    .index('by_run_role', ['runId', 'role'])
    .index('by_messageId', ['messageId']),

  /**
   * @deprecated Per-user conversation-mode preference for older clients.
   * Kept separate from enhancer configuration because chat/code selections are
   * valid even when no enhancer has been configured.
   */
  chatroom_conversationModePreferences: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    userId: v.id('users'),
    mode: v.union(
      v.literal('chat'),
      v.literal('code'),
      // @deprecated Retired mode. Kept so historical rows validate; reads remap it to 'code'. Never write it.
      v.literal('code:enhanced')
    ),
    updatedAt: v.number(),
  }).index('by_chatroom_user', ['chatroomId', 'userId']),

  chatroom_taskDeliveryReceipts: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    taskId: v.id('chatroom_tasks'),
    role: v.string(),
    deliveryKind: v.union(
      v.literal('native_inject'),
      // @deprecated enhancer_claim rows predate the job-pipeline retirement
      v.literal('enhancer_claim'),
      v.literal('cli_get_next_task')
    ),
    /**
     * @deprecated Legacy enhancer job linkage; the job table was deleted and no code reads or
     * writes it. Kept so historical rows still validate.
     */
    jobId: v.optional(v.string()),
    harnessSessionId: v.optional(v.string()),
    deliveredAt: v.number(),
    startedAt: v.optional(v.number()),
  })
    .index('by_chatroom_role_task', ['chatroomId', 'role', 'taskId'])
    .index('by_taskId', ['taskId'])
    // Added: positive-start evidence for one room's task and delivery kind.
    .index('by_chatroom_task_kind_started_delivered', [
      'chatroomId',
      'taskId',
      'deliveryKind',
      'startedAt',
      'deliveredAt',
    ]),

  /**
   * One captured prompt artifact per document: the receiving session's Chatroom
   * instructions (`system`, key = observation UUID), the accepted task-delivery text
   * (`delivery`, key = attempt UUID) and the governing sender → recipient handoff
   * template (`template`, key = message id). Insert-only; never patched.
   * Text never enters an index, a timeline payload, a receipt or an export.
   */
  chatroom_promptSnapshots: defineTable(promptSnapshotRowValidator).index(
    'by_chatroom_kind_role_key',
    ['chatroomId', 'kind', 'role', 'key']
  ),

  /**
   * Small immutable header proving one confirmed delivery attempt: the frozen
   * message/task/role/attempt identity plus references to its captured artifacts.
   * Written even when text capture fails, so "confirmed delivery, nothing captured"
   * stays representable.
   */
  chatroom_promptDeliveries: defineTable({
    chatroomId: v.id('chatroom_rooms'),
    messageId: v.id('chatroom_messages'),
    taskId: v.id('chatroom_tasks'),
    role: v.string(),
    harness: v.optional(agentHarnessValidator),
    deliveryKind: promptDeliveryKindValidator,
    attemptId: v.string(),
    deliveredAt: v.number(),
    systemKey: v.optional(v.string()),
    deliverySnapshotId: v.optional(v.id('chatroom_promptSnapshots')),
  })
    .index('by_chatroom_message_deliveredAt', ['chatroomId', 'messageId', 'deliveredAt'])
    .index('by_chatroom_attempt', ['chatroomId', 'attemptId']),

  /**
   * Single daemon-fed capability snapshot for a machine. Stable identity stays
   * on chatroom_machines; heartbeat and connectivity stay on the liveness and
   * status projections. This row contains only volatile discovery data used by
   * the web launch/configuration UI.
   */
  chatroom_machineCapabilities: defineTable({
    machineId: v.string(),
    lastSeenAt: v.optional(v.number()),
    availableHarnesses: v.optional(v.array(agentHarnessValidator)),
    harnessVersions: v.optional(
      v.record(v.string(), v.object({ version: v.string(), major: v.number() }))
    ),
    /**
     * @deprecated Docker is no longer required or reported. Retained so
     * existing capability rows validate; `unsetMachineDockerAvailability`
     * clears both fields. Remove in Phase 2.
     */
    dockerAvailable: v.optional(v.boolean()),
    /** @deprecated See `dockerAvailable`. Retained until Phase 2. */
    dockerCheckedAt: v.optional(v.number()),
    /** @deprecated Models live in chatroom_machineHarnessModels. Kept as a transition fallback until the follow-up removal. */
    availableModels: v.optional(v.record(v.string(), v.array(v.string()))),
    workspaces: v.optional(
      v.array(
        v.object({
          workspaceId: v.string(),
          cwd: v.string(),
          name: v.string(),
          agents: v.optional(v.array(v.any())),
          harnesses: v.optional(
            v.array(
              v.object({
                name: v.string(),
                displayName: v.string(),
                agents: v.array(
                  v.object({
                    name: v.string(),
                    mode: v.union(v.literal('subagent'), v.literal('primary'), v.literal('all')),
                    model: v.optional(
                      v.object({
                        providerID: v.string(),
                        modelID: v.string(),
                      })
                    ),
                    description: v.optional(v.string()),
                  })
                ),
                providers: v.array(
                  v.object({
                    providerID: v.string(),
                    name: v.string(),
                    models: v.array(v.object({ modelID: v.string(), name: v.string() })),
                  })
                ),
                configSchema: v.optional(v.any()),
              })
            )
          ),
        })
      )
    ),
    updatedAt: v.number(),
  })
    .index('by_machineId', ['machineId'])
    .index('by_lastSeenAt', ['lastSeenAt']),

  /** @deprecated Split into chatroom_machineHarnessModels by migrateMachineAvailableModelsToHarnessRows. Read only as a transition fallback; drop in a follow-up after the migration has run everywhere. */
  chatroom_machineAvailableModels: defineTable({
    machineId: v.string(),
    availableModels: v.record(v.string(), v.array(v.string())),
    updatedAt: v.number(),
  }).index('by_machineId', ['machineId']),

  /** Daemon-discovered model list for one harness on one machine. One row per (machineId, agentHarness). */
  chatroom_machineHarnessModels: defineTable({
    machineId: v.string(),
    // Accept keys from old daemons, including retired harness names.
    agentHarness: v.string(),
    models: v.array(v.string()),
    updatedAt: v.number(),
  }).index('by_machine_harness', ['machineId', 'agentHarness']),

  /**
   * One apply-to-machine run. `start` inserts it in `discovering`; `discoverStep`
   * pages workspace rows into one job per eligible target chatroom and one lane
   * row per non-empty slot, then starts one lane chain per slot. Outcome counters
   * live on the lane rows. Never holds a target list on the document.
   */
  chatroom_applyToMachineRuns: defineTable({
    userId: v.id('users'),
    sourceChatroomId: v.id('chatroom_rooms'),
    sourceWorkspaceId: v.id('chatroom_workspaces'),
    machineId: v.string(),
    sourceTeamStructureId: v.string(),
    sourceTeamName: v.string(),
    sourceWorkspaceLabel: v.string(),
    sourceHasSavedSettings: v.boolean(),
    sourceDigest: v.string(),
    status: applyToMachineRunStatusValidator,
    discoveryCursor: v.optional(v.string()),
    totalTargets: v.number(),
    /** Discovery chain restarts only; each lane owns its own restartCount. */
    restartCount: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
    expiresAt: v.optional(v.number()),
    dismissedAt: v.optional(v.number()),
  })
    .index('by_machineId_completedAt', ['machineId', 'completedAt'])
    .index('by_sourceChatroom_createdAt', ['sourceChatroomId', 'createdAt'])
    .index('by_status_updatedAt', ['status', 'updatedAt'])
    .index('by_expiresAt', ['expiresAt']),

  /** One parallel worker lane inside an apply-to-machine run. At most K rows per run. */
  chatroom_applyToMachineRunLanes: defineTable({
    runId: v.id('chatroom_applyToMachineRuns'),
    slot: v.number(),
    status: applyToMachineLaneStatusValidator,
    totalTargets: v.number(),
    processedTargets: v.number(),
    changedTargets: v.number(),
    unchangedTargets: v.number(),
    skippedTargets: v.number(),
    failedTargets: v.number(),
    /** Consecutive dead-chain restarts of this lane. */
    restartCount: v.number(),
    /** Monotonic per-lane step counter and fence; every step schedules the next with +1. */
    chainToken: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    finishedAt: v.optional(v.number()),
  })
    .index('by_run_slot', ['runId', 'slot'])
    .index('by_status_updatedAt', ['status', 'updatedAt']),

  /** One pending or settled chatroom job inside an apply-to-machine run. */
  chatroom_applyToMachineJobs: defineTable({
    runId: v.id('chatroom_applyToMachineRuns'),
    /** Lane slot 0..APPLY_TO_MACHINE_WORKER_POOL_SIZE-1; job belongs to this lane only. */
    slot: v.number(),
    chatroomId: v.id('chatroom_rooms'),
    workspaceId: v.id('chatroom_workspaces'),
    team: v.union(applyToMachineAssignmentTokenValidator, v.null()),
    displayName: v.string(),
    status: applyToMachineJobStatusValidator,
    outcome: v.optional(applyToMachineTargetOutcomeValidator),
    reason: v.optional(v.string()),
    failedRoles: v.optional(v.array(applyToMachineFailedRoleValidator)),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index('by_run_createdAt', ['runId', 'createdAt'])
    .index('by_run_slot_status_createdAt', ['runId', 'slot', 'status', 'createdAt'])
    .index('by_run_chatroom', ['runId', 'chatroomId']),
});
