/**
 * Shared error codes for backend errors that the CLI needs to handle.
 *
 * Used with ConvexError to provide structured, machine-readable error responses.
 * Both the backend (Convex functions) and CLI can import this module to share
 * error code definitions and determine appropriate error handling behavior.
 *
 * CONVENTION:
 * - Throw `ConvexError({ code, message, fields? })` for exceptional conditions.
 * - Return a discriminated union (e.g. `GetNextTaskResponse`) when the failure
 *   is a normal expected business outcome the caller MUST branch on.
 * - Decision rule: "Will most callers branch on this outcome rather than treat
 *   it as an error? → union. Otherwise → throw."
 * - Bare-string throws (`throw new ConvexError('...')`) are forbidden by the
 *   enforcement test. New code must always use the structured form.
 * - Every code used in a `throw new ConvexError({ code: ... })` must be
 *   registered here. The enforcement test verifies this at CI time.
 *
 * To add a new error code:
 * 1. Add the string literal to the `BackendErrorCode` union type
 * 2. Add the corresponding entry to `BACKEND_ERROR_CODES`
 * 3. Add it to either `FATAL_ERROR_CODES` or `NON_FATAL_ERROR_CODES`
 *    (the test suite verifies every code is classified)
 * 4. The enforcement test will automatically verify it's registered.
 */

/**
 * All known backend error codes as a string literal union.
 * Each code uniquely identifies an error condition.
 */
export type BackendErrorCode =
  // ── Authentication & Authorization ─────────────────────────────────────
  | 'SESSION_INVALID'
  | 'FEATURE_DISABLED'
  | 'NOT_AUTHENTICATED'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'ACCESS_DENIED'
  | 'AUTH_FAILED'
  | 'EMAIL_ALREADY_EXISTS'
  | 'NO_GOOGLE_ACCOUNT'
  | 'GOOGLE_ACCOUNT_IN_USE'
  | 'INVALID_USER_TYPE'
  | 'USER_TYPE_MISMATCH'
  | 'USER_NOT_FOUND'
  | 'OAUTH_ERROR'
  | 'LOGIN_ERROR'

  // ── Chatroom ──────────────────────────────────────────────────────────
  | 'CHATROOM_NOT_FOUND'
  | 'TEAM_REQUIRED'
  | 'CONFIGURATION_ERROR'

  // ── Breakout rooms ────────────────────────────────────────────────────
  | 'BREAKOUT_SESSION_NOT_PERMITTED'
  | 'BREAKOUT_COMMANDS_REQUIRED'
  | 'BREAKOUT_DOCKER_NOT_READY'
  | 'BREAKOUT_HARNESS_CREDENTIAL_MISSING'
  | 'BREAKOUT_MACHINE_OFFLINE'
  | 'BREAKOUT_RUNNING_CAP_REACHED'
  | 'BREAKOUT_ACTIVE_CAP_REACHED'
  | 'BREAKOUT_PARENT_NO_PRIMARY_WORKSPACE'
  | 'BREAKOUT_PARENT_ARCHIVED'
  | 'BREAKOUT_NESTED_NOT_ALLOWED'
  | 'BREAKOUT_MACHINE_NOT_SEED_MACHINE'
  | 'BREAKOUT_HARNESS_UNSUPPORTED'
  | 'BREAKOUT_ROOM_RETIRED'
  | 'BREAKOUT_MACHINE_MISMATCH'
  | 'BREAKOUT_WORKSPACE_RESERVED'
  | 'BREAKOUT_FEATURE_UNAVAILABLE'
  | 'BREAKOUT_ROOM_EXPORT_UNSUPPORTED'
  | 'BREAKOUT_ROOM_NOT_FOUND'

  // ── Participants ───────────────────────────────────────────────────────
  | 'PARTICIPANT_NOT_FOUND'

  // ── Context ────────────────────────────────────────────────────────────
  | 'CONTEXT_NOT_FOUND'
  | 'CONTEXT_RESTRICTED'

  // ── Messages ───────────────────────────────────────────────────────────
  | 'INVALID_ROLE'
  | 'INVALID_CONTENT'
  | 'VALIDATION_ERROR'
  | 'UNKNOWN_PARAM'
  | 'INVALID_CONVERSION'
  | 'INVALID_STATE'
  | 'INVALID_STDIN_FORMAT'
  | 'MISSING_STDIN'
  | 'MISSING_SPECIFICATION'

  // ── Tasks ─────────────────────────────────────────────────────────────
  | 'TASK_NOT_FOUND'
  | 'INVALID_TASK'
  | 'QUEUED_MESSAGE_NOT_FOUND'
  | 'INVALID_TASK_STATUS'
  | 'TASK_INVALID_TRANSITION'
  | 'TASK_MISSING_REQUIRED_FIELD'
  | 'TASK_VALIDATION_FAILED'

  // ── Backlog ────────────────────────────────────────────────────────────
  | 'BACKLOG_ITEM_NOT_FOUND'
  | 'BACKLOG_ITEM_WRONG_CHATROOM'
  | 'BACKLOG_ITEM_ALREADY_CLAIMED'
  | 'BACKLOG_INVALID_TRANSITION'
  | 'BACKLOG_MISSING_REQUIRED_FIELD'
  | 'BACKLOG_VALIDATION_FAILED'
  | 'CONTENT_EMPTY'
  | 'REASON_EMPTY'

  // ── Commands ──────────────────────────────────────────────────────────
  | 'NOT_AUTHORIZED_MACHINE'
  | 'COMMAND_NOT_FOUND'
  | 'COMMAND_NOT_DISCOVERED'
  | 'RUN_NOT_FOUND'
  | 'RUN_WRONG_MACHINE'
  | 'COMMAND_NOT_RUNNING'
  | 'TOO_MANY_COMMANDS'
  | 'INVALID_STATE_TRANSITION'
  | 'INVALID_RUN_STATE_TRANSITION'
  | 'OUTPUT_CHUNK_TOO_LARGE'

  // ── Integrations ──────────────────────────────────────────────────────
  | 'NOT_FOUND'
  | 'INVALID_BOT_TOKEN'
  | 'WEBHOOK_REGISTRATION_FAILED'
  | 'WEBHOOK_REMOVAL_FAILED'

  // ── Workflows ─────────────────────────────────────────────────────────
  | 'WORKFLOW_REQUIRED'

  // ── Agent / Machine ──────────────────────────────────────────────────
  | 'ALREADY_CONNECTED'
  | 'CONNECT_ERROR'
  | 'UNSAFE_DISCONNECT'
  | 'CHATROOM_NO_TEAM_ID'

  // ── Direct Harness Sessions ──────────────────────────────────────────
  | 'HARNESS_SESSION_INVALID_AGENT'
  | 'HARNESS_SESSION_INVALID_PROMPT'
  | 'HARNESS_SESSION_CLOSED'
  | 'HARNESS_SESSION_UNKNOWN_AGENT'

  // ── Skills ──────────────────────────────────────────────────────────
  | 'SKILL_NOT_FOUND_OR_DISABLED'

  // ── Saved Commands ──────────────────────────────────────────────────
  | 'COMMAND_NAME_EMPTY'
  | 'COMMAND_NAME_DUPLICATE'
  | 'COMMAND_PROMPT_EMPTY'
  | 'SAVED_COMMAND_NOT_FOUND'
  | 'SAVED_COMMAND_INVALID'
  | 'COMMAND_TYPE_IMMUTABLE'

  // ── Attendance ──────────────────────────────────────────────────────
  | 'NAME_REQUIRED'
  | 'ATTENDANCE_NOT_FOUND'
  | 'ATTENDANCE_DELETE_UNAUTHORIZED'

  // ── Items ──────────────────────────────────────────────────────────
  | 'ITEM_NOT_FOUND'
  | 'INVALID_ITEM'
  | 'INVALID_ITEM_STATUS'
  | 'INVALID_MESSAGE'
  | 'INVALID_PAGE'
  | 'MESSAGE_NOT_FOUND'

  // ── Git clone & workspace ─────────────────────────────────────────
  | 'INVALID_REPO_URL'
  | 'INVALID_WORKING_DIR'
  | 'UNKNOWN_TEAM_STRUCTURE'
  | 'MACHINE_NOT_FOUND'
  | 'MACHINE_ONLINE'
  | 'MACHINE_OFFLINE'
  | 'MACHINE_DELETION_IN_PROGRESS'
  | 'GIT_CLONE_REQUEST_NOT_FOUND'
  | 'GIT_CLONE_PATH_MISMATCH'

  // ── Workspace binding ─────────────────────────────────────────────────
  | 'WORKSPACE_ALREADY_BOUND'
  | 'WORKSPACE_SWITCH_CONFLICT'

  // ── Project roots ─────────────────────────────────────────────────
  | 'PROJECT_ROOT_DUPLICATE'
  | 'PROJECT_ROOT_NESTED'
  | 'PROJECT_ROOT_LIMIT_REACHED'
  | 'REPOSITORY_LEDGER_REQUEST_NOT_FOUND'

  // ── Bulk create ───────────────────────────────────────────────────
  | 'BULK_CREATE_LIMIT_EXCEEDED'

  // ── Folder browse ─────────────────────────────────────────────────
  | 'FOLDER_BROWSE_NOT_FOUND'
  | 'FOLDER_BROWSE_EXPIRED'
  | 'FOLDER_BROWSE_INVALID_PATH'
  | 'FOLDER_BROWSE_INVALID_LISTING'

  // ── Messages & chatrooms ──────────────────────────────────────────
  | 'CHATROOM_ID_REQUIRED'
  | 'CHATROOM_NOT_ACTIVE'
  | 'DUPLICATE_SNIPPET_REFERENCE'
  | 'EMPTY_CONTENT'
  | 'INVALID_REORDER_TARGET'
  | 'INVALID_SNIPPET_REFERENCE'
  | 'INVALID_TARGET_ROLE'
  | 'INVALID_TASK_ENVELOPE'
  | 'QUEUE_ITEM_NOT_IN_CHATROOM'
  | 'QUEUE_TOO_LARGE_TO_REORDER'
  | 'TOO_MANY_ATTACHMENTS'
  | 'NO_ACTIVE_TASK'
  | 'INVALID_PLAN'
  | 'INVALID_SUPERSEDES'
  | 'PLAN_NOT_FOUND'
  | 'INVALID_GROUNDING'
  | 'GROUNDING_NOT_FOUND'
  | 'GROUNDING_TOO_LONG'
  | 'GROUNDING_TITLE_MISSING'
  | 'GROUNDING_SECTION_MISSING'
  | 'GROUNDING_SECTION_ORDER'
  | 'GROUNDING_SECTION_EMPTY'
  | 'GROUNDING_FENCE_UNCLOSED'

  // ── Documents ─────────────────────────────────────────────────────
  | 'INVALID_DOCUMENT_KIND'
  | 'INVALID_DOCUMENT_AUTHOR'
  | 'DOCUMENT_NOT_FOUND'
  | 'STALE_DOCUMENT_VERSION'
  | 'INVALID_PRD'
  | 'INVALID_PLAN_AUTHOR'

  // ── Scheduled prompts & standing instructions ─────────────────────
  | 'CONTENT_TOO_LONG'
  | 'EMPTY_PROMPT'
  | 'INVALID_SCHEDULE'
  | 'LIFECYCLE_DISABLED'
  | 'NOTHING_TO_UPDATE'
  | 'SCHEDULE_FINISHED'
  | 'TITLE_REQUIRED'
  | 'TITLE_TOO_LONG'

  // ── Agentic queries & harnesses ───────────────────────────────────
  | 'HARNESS_SESSION_ALREADY_ASSOCIATED'
  | 'INVALID_HARNESS'
  | 'INVALID_RESULT'
  | 'INVALID_STATUS'
  | 'UNSUPPORTED_HARNESS_TYPE'

  // ── Machine commands & logs ───────────────────────────────────────
  | 'LOG_OBSERVER_NOT_ACTIVE'
  | 'TAIL_TOO_LARGE'
  | 'NOT_AUTHORIZED'

  // ── Admin, invites & sign-up ──────────────────────────────────────
  | 'INVALID_INPUT'
  | 'INTERNAL_ERROR'
  | 'INVITE_INVALID'
  | 'INVITE_EMAIL_MISMATCH'
  | 'SIGNUP_DISABLED'

  // ── File attachments ──────────────────────────────────────────────
  | 'FILE_ATTACHMENT_NOT_FOUND'
  | 'FILE_ATTACHMENT_INVALID_STATE'
  | 'FILE_ATTACHMENT_INVALID'
  | 'FILE_ATTACHMENT_TOO_LARGE'
  | 'FILE_ATTACHMENT_TYPE_NOT_ALLOWED'
  | 'FILE_ATTACHMENT_INVALID_FILENAME'
  | 'FILE_ATTACHMENT_EXCEEDS_QUOTA'
  | 'FILE_ATTACHMENT_LIMIT_EXCEEDED'
  | 'FILE_ATTACHMENT_TOO_MANY_PENDING'
  | 'FILE_ATTACHMENTS_REQUIRE_USER_TARGET'
  | 'FILE_UPLOADS_UNAVAILABLE'
  | 'WEB_SESSION_REQUIRED'

  // ── Integrations ──────────────────────────────────────────────────
  | 'INTEGRATION_NOT_FOUND'
  | 'INTEGRATION_WRONG_PLATFORM'
  | 'INTEGRATION_DISABLED'
  | 'INTEGRATION_NOT_CONFIGURED'
  | 'TELEGRAM_SEND_FAILED'

  // ── Conflict ──────────────────────────────────────────────────────
  | 'CONFLICT'

  // ── Chatroom transfer (export / import) ───────────────────────────────
  | 'EXPORT_PAGE_STALLED'
  | 'EXPORT_MACHINE_TOO_LARGE'
  | 'IMPORT_UNKNOWN_TEAM_STRUCTURE'
  | 'IMPORT_INVALID_WORKING_DIR'
  | 'IMPORT_MACHINE_NOT_FOUND'
  | 'IMPORT_MACHINE_NOT_OWNED'
  | 'IMPORT_TARGET_NOT_IMPORTING'
  | 'IMPORT_CHUNK_FAILED'

  // ── Agent configuration (agents.applyConfig / agents.getAgentModelOptions) ──
  | 'AGENT_CONFIG_ROLE_NOT_IN_TEAM'
  | 'AGENT_CONFIG_TEAM_MISMATCH'
  | 'AGENT_CONFIG_NO_WORKSPACE'
  | 'AGENT_CONFIG_HARNESS_UNAVAILABLE'
  | 'AGENT_CONFIG_MODEL_UNAVAILABLE'
  | 'AGENT_CONFIG_NOT_REMOTE'

  // ── Team switch admission gates ──────────────────────────────────────
  | 'TEAM_SWITCH_IN_PROGRESS'
  | 'AGENT_OPERATION_LIMIT'

  // ── Machine backups ───────────────────────────────────────────────────
  | 'BACKUP_NOT_FOUND'
  | 'BACKUP_INVALID_FILENAME'
  | 'BACKUP_REQUEST_ACTIVE'
  | 'BACKUP_TOO_LARGE'
  | 'BACKUP_NOT_READY'
  | 'BACKUP_SIZE_MISMATCH';

/**
 * Mapping of error names to their string code values.
 * Use this for programmatic access to error codes (avoids typos in string literals).
 */
export const BACKEND_ERROR_CODES = {
  // ── Authentication & Authorization ─────────────────────────────────────
  /** Session is invalid or expired */
  SESSION_INVALID: 'SESSION_INVALID',
  /** Feature is disabled by admin config */
  FEATURE_DISABLED: 'FEATURE_DISABLED',
  /** User is not authenticated */
  NOT_AUTHENTICATED: 'NOT_AUTHENTICATED',
  /** User lacks required permissions */
  UNAUTHORIZED: 'UNAUTHORIZED',
  /** User is authenticated but action is forbidden */
  FORBIDDEN: 'FORBIDDEN',
  /** Access denied to a resource */
  ACCESS_DENIED: 'ACCESS_DENIED',
  /** Authentication attempt failed */
  AUTH_FAILED: 'AUTH_FAILED',
  /** Email is already registered */
  EMAIL_ALREADY_EXISTS: 'EMAIL_ALREADY_EXISTS',
  /** User has no linked Google account */
  NO_GOOGLE_ACCOUNT: 'NO_GOOGLE_ACCOUNT',
  /** A different Google account is already linked */
  GOOGLE_ACCOUNT_IN_USE: 'GOOGLE_ACCOUNT_IN_USE',
  /** User type does not match expected type */
  INVALID_USER_TYPE: 'INVALID_USER_TYPE',
  /** User type mismatch between expected and actual */
  USER_TYPE_MISMATCH: 'USER_TYPE_MISMATCH',
  /** User record not found */
  USER_NOT_FOUND: 'USER_NOT_FOUND',
  /** OAuth flow error */
  OAUTH_ERROR: 'OAUTH_ERROR',
  /** Login error */
  LOGIN_ERROR: 'LOGIN_ERROR',

  // ── Chatroom ──────────────────────────────────────────────────────────
  /** Chatroom not found */
  CHATROOM_NOT_FOUND: 'CHATROOM_NOT_FOUND',
  /** Team must have at least one role */
  TEAM_REQUIRED: 'TEAM_REQUIRED',
  /** Chatroom configuration error (e.g. missing teamId) */
  CONFIGURATION_ERROR: 'CONFIGURATION_ERROR',

  // ── Breakout rooms ────────────────────────────────────────────────────
  /** A breakout session cannot call this function (it requires a user session) */
  BREAKOUT_SESSION_NOT_PERMITTED: 'BREAKOUT_SESSION_NOT_PERMITTED',
  /** A CLI session cannot run agent commands in a breakout room; use `chatroom breakout` */
  BREAKOUT_COMMANDS_REQUIRED: 'BREAKOUT_COMMANDS_REQUIRED',
  /** Docker is not ready on the room's machine */
  BREAKOUT_DOCKER_NOT_READY: 'BREAKOUT_DOCKER_NOT_READY',
  /** No credential for the harness's provider is stored on the room's machine */
  BREAKOUT_HARNESS_CREDENTIAL_MISSING: 'BREAKOUT_HARNESS_CREDENTIAL_MISSING',
  /** The room's machine is offline */
  BREAKOUT_MACHINE_OFFLINE: 'BREAKOUT_MACHINE_OFFLINE',
  /** The machine already runs the maximum number of breakout rooms */
  BREAKOUT_RUNNING_CAP_REACHED: 'BREAKOUT_RUNNING_CAP_REACHED',
  /** The parent chatroom already has the maximum number of breakout rooms */
  BREAKOUT_ACTIVE_CAP_REACHED: 'BREAKOUT_ACTIVE_CAP_REACHED',
  /** The parent has no active primary workspace to seed a room from */
  BREAKOUT_PARENT_NO_PRIMARY_WORKSPACE: 'BREAKOUT_PARENT_NO_PRIMARY_WORKSPACE',
  /** The parent chatroom is archived */
  BREAKOUT_PARENT_ARCHIVED: 'BREAKOUT_PARENT_ARCHIVED',
  /** A breakout room cannot itself have breakout children */
  BREAKOUT_NESTED_NOT_ALLOWED: 'BREAKOUT_NESTED_NOT_ALLOWED',
  /** The requested machine is not the parent primary workspace's machine */
  BREAKOUT_MACHINE_NOT_SEED_MACHINE: 'BREAKOUT_MACHINE_NOT_SEED_MACHINE',
  /** The configured harness is not supported inside a breakout room */
  BREAKOUT_HARNESS_UNSUPPORTED: 'BREAKOUT_HARNESS_UNSUPPORTED',
  /** The breakout room is retired */
  BREAKOUT_ROOM_RETIRED: 'BREAKOUT_ROOM_RETIRED',
  /** The agent target machine or working dir does not match the room's container */
  BREAKOUT_MACHINE_MISMATCH: 'BREAKOUT_MACHINE_MISMATCH',
  /** The working dir belongs to a breakout room and is reserved for it */
  BREAKOUT_WORKSPACE_RESERVED: 'BREAKOUT_WORKSPACE_RESERVED',
  /** Host processes cannot run in a breakout room */
  BREAKOUT_FEATURE_UNAVAILABLE: 'BREAKOUT_FEATURE_UNAVAILABLE',
  /** Breakout rooms are not exportable yet */
  BREAKOUT_ROOM_EXPORT_UNSUPPORTED: 'BREAKOUT_ROOM_EXPORT_UNSUPPORTED',
  /** The breakout room does not exist */
  BREAKOUT_ROOM_NOT_FOUND: 'BREAKOUT_ROOM_NOT_FOUND',

  // ── Participants ───────────────────────────────────────────────────────
  /** Participant not found in chatroom */
  PARTICIPANT_NOT_FOUND: 'PARTICIPANT_NOT_FOUND',

  // ── Context ────────────────────────────────────────────────────────────
  /** Context document not found */
  CONTEXT_NOT_FOUND: 'CONTEXT_NOT_FOUND',
  /** Context access restricted */
  CONTEXT_RESTRICTED: 'CONTEXT_RESTRICTED',

  // ── Messages ───────────────────────────────────────────────────────────
  /** Invalid sender role */
  INVALID_ROLE: 'INVALID_ROLE',
  /** Message content is invalid or empty */
  INVALID_CONTENT: 'INVALID_CONTENT',
  /** Generic validation error */
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  /** Unknown parameter in request */
  UNKNOWN_PARAM: 'UNKNOWN_PARAM',
  /** Invalid conversion attempt */
  INVALID_CONVERSION: 'INVALID_CONVERSION',
  /** Invalid state for the operation */
  INVALID_STATE: 'INVALID_STATE',
  /** Invalid stdin format */
  INVALID_STDIN_FORMAT: 'INVALID_STDIN_FORMAT',
  /** Missing required stdin input */
  MISSING_STDIN: 'MISSING_STDIN',
  /** Missing required specification */
  MISSING_SPECIFICATION: 'MISSING_SPECIFICATION',

  // ── Tasks ─────────────────────────────────────────────────────────────
  /** Task not found */
  TASK_NOT_FOUND: 'TASK_NOT_FOUND',
  /** Task reference is invalid (e.g. belongs to different chatroom) */
  INVALID_TASK: 'INVALID_TASK',
  /** Queued message referenced by task not found */
  QUEUED_MESSAGE_NOT_FOUND: 'QUEUED_MESSAGE_NOT_FOUND',
  /** Task status is invalid for the operation */
  INVALID_TASK_STATUS: 'INVALID_TASK_STATUS',
  /** Invalid task state transition */
  TASK_INVALID_TRANSITION: 'TASK_INVALID_TRANSITION',
  /** Task missing required field */
  TASK_MISSING_REQUIRED_FIELD: 'TASK_MISSING_REQUIRED_FIELD',
  /** Task validation failed */
  TASK_VALIDATION_FAILED: 'TASK_VALIDATION_FAILED',

  // ── Backlog ────────────────────────────────────────────────────────────
  /** Backlog item not found */
  BACKLOG_ITEM_NOT_FOUND: 'BACKLOG_ITEM_NOT_FOUND',
  /** Backlog item does not belong to the specified chatroom */
  BACKLOG_ITEM_WRONG_CHATROOM: 'BACKLOG_ITEM_WRONG_CHATROOM',
  /** Backlog item is already deployed in a breakout room */
  BACKLOG_ITEM_ALREADY_CLAIMED: 'BACKLOG_ITEM_ALREADY_CLAIMED',
  /** Invalid backlog item status transition */
  BACKLOG_INVALID_TRANSITION: 'BACKLOG_INVALID_TRANSITION',
  /** Backlog item missing required field */
  BACKLOG_MISSING_REQUIRED_FIELD: 'BACKLOG_MISSING_REQUIRED_FIELD',
  /** Backlog item validation failed */
  BACKLOG_VALIDATION_FAILED: 'BACKLOG_VALIDATION_FAILED',
  /** Content is empty or whitespace-only */
  CONTENT_EMPTY: 'CONTENT_EMPTY',
  /** Reason is required but empty */
  REASON_EMPTY: 'REASON_EMPTY',

  // ── Commands ──────────────────────────────────────────────────────────
  /** Not authorized for the target machine */
  NOT_AUTHORIZED_MACHINE: 'NOT_AUTHORIZED_MACHINE',
  /** Command not found */
  COMMAND_NOT_FOUND: 'COMMAND_NOT_FOUND',
  /** Only discovered scripts can be run */
  COMMAND_NOT_DISCOVERED: 'COMMAND_NOT_DISCOVERED',
  /** Command run not found */
  RUN_NOT_FOUND: 'RUN_NOT_FOUND',
  /** Run does not belong to the specified machine */
  RUN_WRONG_MACHINE: 'RUN_WRONG_MACHINE',
  /** Command is not currently running */
  COMMAND_NOT_RUNNING: 'COMMAND_NOT_RUNNING',
  /** Too many commands synced at once */
  TOO_MANY_COMMANDS: 'TOO_MANY_COMMANDS',
  /** Invalid command status transition */
  INVALID_STATE_TRANSITION: 'INVALID_STATE_TRANSITION',
  /** Invalid run status transition (e.g. killed → stopped race condition) */
  INVALID_RUN_STATE_TRANSITION: 'INVALID_RUN_STATE_TRANSITION',
  /** Output chunk exceeds size limit */
  OUTPUT_CHUNK_TOO_LARGE: 'OUTPUT_CHUNK_TOO_LARGE',

  // ── Integrations ──────────────────────────────────────────────────────
  /** Generic not found */
  NOT_FOUND: 'NOT_FOUND',
  /** Invalid bot token */
  INVALID_BOT_TOKEN: 'INVALID_BOT_TOKEN',
  /** Webhook registration failed */
  WEBHOOK_REGISTRATION_FAILED: 'WEBHOOK_REGISTRATION_FAILED',
  /** Webhook removal failed */
  WEBHOOK_REMOVAL_FAILED: 'WEBHOOK_REMOVAL_FAILED',

  // ── Workflows ─────────────────────────────────────────────────────────
  /** Workflow is required for this operation */
  WORKFLOW_REQUIRED: 'WORKFLOW_REQUIRED',

  // ── Agent / Machine ──────────────────────────────────────────────────
  /** Already connected to the chatroom */
  ALREADY_CONNECTED: 'ALREADY_CONNECTED',
  /** Connection error */
  CONNECT_ERROR: 'CONNECT_ERROR',
  /** Unsafe disconnect */
  UNSAFE_DISCONNECT: 'UNSAFE_DISCONNECT',
  /** Chatroom has no teamId — cannot build agent config key */
  CHATROOM_NO_TEAM_ID: 'CHATROOM_NO_TEAM_ID',

  // ── Direct Harness Sessions ──────────────────────────────────────────
  /** Agent name is required but was empty or missing */
  HARNESS_SESSION_INVALID_AGENT: 'HARNESS_SESSION_INVALID_AGENT',
  /** Prompt parts are required but were empty */
  HARNESS_SESSION_INVALID_PROMPT: 'HARNESS_SESSION_INVALID_PROMPT',
  /** Cannot submit prompt to a closed or failed session */
  HARNESS_SESSION_CLOSED: 'HARNESS_SESSION_CLOSED',
  /** Agent name not found in the machine registry */
  HARNESS_SESSION_UNKNOWN_AGENT: 'HARNESS_SESSION_UNKNOWN_AGENT',

  // ── Skills ────────────────────────────────────────────────────────────
  /** Skill not found or disabled */
  SKILL_NOT_FOUND_OR_DISABLED: 'SKILL_NOT_FOUND_OR_DISABLED',

  // ── Saved Commands ──────────────────────────────────────────────────
  /** Command name must not be empty */
  COMMAND_NAME_EMPTY: 'COMMAND_NAME_EMPTY',
  /** Command name already exists in this scope */
  COMMAND_NAME_DUPLICATE: 'COMMAND_NAME_DUPLICATE',
  /** Command prompt must not be empty */
  COMMAND_PROMPT_EMPTY: 'COMMAND_PROMPT_EMPTY',
  /** Saved command not found */
  SAVED_COMMAND_NOT_FOUND: 'SAVED_COMMAND_NOT_FOUND',
  /** Saved command has invalid state for the operation */
  SAVED_COMMAND_INVALID: 'SAVED_COMMAND_INVALID',
  /** Cannot change command type */
  COMMAND_TYPE_IMMUTABLE: 'COMMAND_TYPE_IMMUTABLE',

  // ── Attendance ──────────────────────────────────────────────────────
  /** Name is required for anonymous attendance */
  NAME_REQUIRED: 'NAME_REQUIRED',
  /** Attendance record not found */
  ATTENDANCE_NOT_FOUND: 'ATTENDANCE_NOT_FOUND',
  /** Not authorized to delete attendance record */
  ATTENDANCE_DELETE_UNAUTHORIZED: 'ATTENDANCE_DELETE_UNAUTHORIZED',

  // ── Items / Messages ────────────────────────────────────────────────
  /** Item not found */
  ITEM_NOT_FOUND: 'ITEM_NOT_FOUND',
  /** Invalid item reference */
  INVALID_ITEM: 'INVALID_ITEM',
  /** Invalid item status for the operation */
  INVALID_ITEM_STATUS: 'INVALID_ITEM_STATUS',
  /** Invalid message reference */
  INVALID_MESSAGE: 'INVALID_MESSAGE',
  /** The page id is not a user message */
  INVALID_PAGE: 'INVALID_PAGE',
  /** Message not found */
  MESSAGE_NOT_FOUND: 'MESSAGE_NOT_FOUND',

  // ── Git clone & workspace ─────────────────────────────────────────
  /** Git repository URL failed validation */
  INVALID_REPO_URL: 'INVALID_REPO_URL',
  /** Working directory failed validation (not absolute, unsafe characters, or the root) */
  INVALID_WORKING_DIR: 'INVALID_WORKING_DIR',
  /** Team structure id is not a known preset */
  UNKNOWN_TEAM_STRUCTURE: 'UNKNOWN_TEAM_STRUCTURE',
  /** Machine is not registered */
  MACHINE_NOT_FOUND: 'MACHINE_NOT_FOUND',
  /** Machine is online; stop the daemon first */
  MACHINE_ONLINE: 'MACHINE_ONLINE',
  /** Machine is offline */
  MACHINE_OFFLINE: 'MACHINE_OFFLINE',
  /** Machine is still being deleted; retry shortly */
  MACHINE_DELETION_IN_PROGRESS: 'MACHINE_DELETION_IN_PROGRESS',
  /** Git clone request not found */
  GIT_CLONE_REQUEST_NOT_FOUND: 'GIT_CLONE_REQUEST_NOT_FOUND',
  /** Reported clone path does not match the requested target path */
  GIT_CLONE_PATH_MISMATCH: 'GIT_CLONE_PATH_MISMATCH',

  // ── Workspace binding ─────────────────────────────────────────────────
  /** The chatroom already has an active workspace; a second distinct one is refused */
  WORKSPACE_ALREADY_BOUND: 'WORKSPACE_ALREADY_BOUND',
  /** The chatroom's active workspace changed since the caller loaded it (expectedWorkspaceId mismatch) */
  WORKSPACE_SWITCH_CONFLICT: 'WORKSPACE_SWITCH_CONFLICT',

  // ── Project roots ─────────────────────────────────────────────────
  /** Project root already exists for this machine */
  PROJECT_ROOT_DUPLICATE: 'PROJECT_ROOT_DUPLICATE',
  /** Project root is inside an existing root */
  PROJECT_ROOT_NESTED: 'PROJECT_ROOT_NESTED',
  /** Machine already has the maximum number of project roots */
  PROJECT_ROOT_LIMIT_REACHED: 'PROJECT_ROOT_LIMIT_REACHED',
  /** Repository ledger request not found for this machine */
  REPOSITORY_LEDGER_REQUEST_NOT_FOUND: 'REPOSITORY_LEDGER_REQUEST_NOT_FOUND',

  // ── Bulk create ───────────────────────────────────────────────────
  /** More than BULK_CREATE_MAX_REPOSITORIES working dirs in one call; nothing was created */
  BULK_CREATE_LIMIT_EXCEEDED: 'BULK_CREATE_LIMIT_EXCEEDED',

  // ── Folder browse ─────────────────────────────────────────────────
  /** Folder browse session not found or not owned by the caller */
  FOLDER_BROWSE_NOT_FOUND: 'FOLDER_BROWSE_NOT_FOUND',
  /** Folder browse session passed its idle expiry */
  FOLDER_BROWSE_EXPIRED: 'FOLDER_BROWSE_EXPIRED',
  /** Browse path or filter failed validation */
  FOLDER_BROWSE_INVALID_PATH: 'FOLDER_BROWSE_INVALID_PATH',
  /** Daemon listing report violated the listing contract */
  FOLDER_BROWSE_INVALID_LISTING: 'FOLDER_BROWSE_INVALID_LISTING',

  // ── Messages & chatrooms ──────────────────────────────────────────
  /** Chatroom id is required for this scope change */
  CHATROOM_ID_REQUIRED: 'CHATROOM_ID_REQUIRED',
  /** The chatroom is not active, so it cannot take this message */
  CHATROOM_NOT_ACTIVE: 'CHATROOM_NOT_ACTIVE',
  /** The same snippet reference appears more than once in a message */
  DUPLICATE_SNIPPET_REFERENCE: 'DUPLICATE_SNIPPET_REFERENCE',
  /** Message content is empty */
  EMPTY_CONTENT: 'EMPTY_CONTENT',
  /** A queued message was asked to move after itself */
  INVALID_REORDER_TARGET: 'INVALID_REORDER_TARGET',
  /** A snippet reference does not resolve to a valid snippet */
  INVALID_SNIPPET_REFERENCE: 'INVALID_SNIPPET_REFERENCE',
  /** The target role is not a valid role for this message */
  INVALID_TARGET_ROLE: 'INVALID_TARGET_ROLE',
  /** The task envelope is malformed */
  INVALID_TASK_ENVELOPE: 'INVALID_TASK_ENVELOPE',
  /** The queued message belongs to another chatroom */
  QUEUE_ITEM_NOT_IN_CHATROOM: 'QUEUE_ITEM_NOT_IN_CHATROOM',
  /** The queue has more than 1000 messages and cannot be reordered */
  QUEUE_TOO_LARGE_TO_REORDER: 'QUEUE_TOO_LARGE_TO_REORDER',
  /** The message has more attachments than allowed */
  TOO_MANY_ATTACHMENTS: 'TOO_MANY_ATTACHMENTS',
  /** The sender role has no active task, so it cannot post an interim notice */
  NO_ACTIVE_TASK: 'NO_ACTIVE_TASK',
  /** The plan markdown does not match the plan template */
  INVALID_PLAN: 'INVALID_PLAN',
  /** The message being superseded is not a plan in this chatroom */
  INVALID_SUPERSEDES: 'INVALID_SUPERSEDES',
  /** No plan message matches the given id in this chatroom */
  PLAN_NOT_FOUND: 'PLAN_NOT_FOUND',
  /** The grounding markdown does not match the grounding template */
  INVALID_GROUNDING: 'INVALID_GROUNDING',
  /** No grounding message matches the given id in this chatroom */
  GROUNDING_NOT_FOUND: 'GROUNDING_NOT_FOUND',
  /** The grounding exceeds the maximum number of characters */
  GROUNDING_TOO_LONG: 'GROUNDING_TOO_LONG',
  /** The grounding has no `# ` title line */
  GROUNDING_TITLE_MISSING: 'GROUNDING_TITLE_MISSING',
  /** The grounding is missing a required section */
  GROUNDING_SECTION_MISSING: 'GROUNDING_SECTION_MISSING',
  /** The grounding has an unknown, duplicate or out-of-order section */
  GROUNDING_SECTION_ORDER: 'GROUNDING_SECTION_ORDER',
  /** A grounding section has no usable content */
  GROUNDING_SECTION_EMPTY: 'GROUNDING_SECTION_EMPTY',
  /** A code fence in the grounding is never closed */
  GROUNDING_FENCE_UNCLOSED: 'GROUNDING_FENCE_UNCLOSED',

  // ── Documents ─────────────────────────────────────────────────────
  /** The requested kind is not a publishable document kind (plan/grounding are message kinds) */
  INVALID_DOCUMENT_KIND: 'INVALID_DOCUMENT_KIND',
  /** The sender role may not publish this document kind */
  INVALID_DOCUMENT_AUTHOR: 'INVALID_DOCUMENT_AUTHOR',
  /** No document, plan or grounding matches the given id in this chatroom */
  DOCUMENT_NOT_FOUND: 'DOCUMENT_NOT_FOUND',
  /** The document being revised is not the latest version of its group */
  STALE_DOCUMENT_VERSION: 'STALE_DOCUMENT_VERSION',
  /** The PRD markdown does not match the PRD template */
  INVALID_PRD: 'INVALID_PRD',
  /** Only the architect may publish a plan */
  INVALID_PLAN_AUTHOR: 'INVALID_PLAN_AUTHOR',

  // ── Scheduled prompts & standing instructions ─────────────────────
  /** Content exceeds the maximum length */
  CONTENT_TOO_LONG: 'CONTENT_TOO_LONG',
  /** Scheduled prompt text is empty */
  EMPTY_PROMPT: 'EMPTY_PROMPT',
  /** The schedule is invalid, for example an interval below the minimum */
  INVALID_SCHEDULE: 'INVALID_SCHEDULE',
  /** The item was disabled by a lifecycle event (for example archive) and cannot be changed */
  LIFECYCLE_DISABLED: 'LIFECYCLE_DISABLED',
  /** A field-level update was called without any fields to change */
  NOTHING_TO_UPDATE: 'NOTHING_TO_UPDATE',
  /** A one-time scheduled prompt already ran (completed or failed) and is terminal history */
  SCHEDULE_FINISHED: 'SCHEDULE_FINISHED',
  /** A title is required */
  TITLE_REQUIRED: 'TITLE_REQUIRED',
  /** The title exceeds the maximum length */
  TITLE_TOO_LONG: 'TITLE_TOO_LONG',

  // ── Agentic queries & harnesses ───────────────────────────────────
  /** The run already has a harness session, so it cannot be associated again */
  HARNESS_SESSION_ALREADY_ASSOCIATED: 'HARNESS_SESSION_ALREADY_ASSOCIATED',
  /** The harness name is invalid */
  INVALID_HARNESS: 'INVALID_HARNESS',
  /** The agentic query result failed validation */
  INVALID_RESULT: 'INVALID_RESULT',
  /** The query status does not allow this action */
  INVALID_STATUS: 'INVALID_STATUS',
  /** The harness type is not supported for this operation */
  UNSUPPORTED_HARNESS_TYPE: 'UNSUPPORTED_HARNESS_TYPE',

  // ── Machine commands & logs ───────────────────────────────────────
  /** Log tail sync needs an active log observer on the machine */
  LOG_OBSERVER_NOT_ACTIVE: 'LOG_OBSERVER_NOT_ACTIVE',
  /** The requested log tail exceeds the maximum number of lines */
  TAIL_TOO_LARGE: 'TAIL_TOO_LARGE',
  /** The caller does not hold the claim on this command */
  NOT_AUTHORIZED: 'NOT_AUTHORIZED',

  // ── Admin, invites & sign-up ──────────────────────────────────────
  /** The request input is invalid */
  INVALID_INPUT: 'INVALID_INPUT',
  /** An unexpected internal error occurred */
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  /** The invite code is no longer valid */
  INVITE_INVALID: 'INVITE_INVALID',
  /** The signed-in email does not match the invited email address */
  INVITE_EMAIL_MISMATCH: 'INVITE_EMAIL_MISMATCH',
  /** Self-signup is not enabled */
  SIGNUP_DISABLED: 'SIGNUP_DISABLED',

  // ── File attachments ──────────────────────────────────────────────
  /** The referenced file attachment does not exist or is not visible to the caller */
  FILE_ATTACHMENT_NOT_FOUND: 'FILE_ATTACHMENT_NOT_FOUND',
  /** The attachment is not in the lifecycle state required by this action */
  FILE_ATTACHMENT_INVALID_STATE: 'FILE_ATTACHMENT_INVALID_STATE',
  /** The attachment metadata or payload is malformed */
  FILE_ATTACHMENT_INVALID: 'FILE_ATTACHMENT_INVALID',
  /** The file exceeds the per-file size limit */
  FILE_ATTACHMENT_TOO_LARGE: 'FILE_ATTACHMENT_TOO_LARGE',
  /** The file's MIME type is not on the attachment allowlist */
  FILE_ATTACHMENT_TYPE_NOT_ALLOWED: 'FILE_ATTACHMENT_TYPE_NOT_ALLOWED',
  /** The attachment filename is empty, too long, or contains unsafe characters */
  FILE_ATTACHMENT_INVALID_FILENAME: 'FILE_ATTACHMENT_INVALID_FILENAME',
  /** Uploading this file would exceed the user or chatroom storage quota */
  FILE_ATTACHMENT_EXCEEDS_QUOTA: 'FILE_ATTACHMENT_EXCEEDS_QUOTA',
  /** The handoff already carries the maximum number of attachments */
  FILE_ATTACHMENT_LIMIT_EXCEEDED: 'FILE_ATTACHMENT_LIMIT_EXCEEDED',
  /** The owner already holds the maximum number of unbound uploads */
  FILE_ATTACHMENT_TOO_MANY_PENDING: 'FILE_ATTACHMENT_TOO_MANY_PENDING',
  /** File attachments are only allowed on handoffs addressed to the user */
  FILE_ATTACHMENTS_REQUIRE_USER_TARGET: 'FILE_ATTACHMENTS_REQUIRE_USER_TARGET',
  /** File uploads are disabled on this deployment */
  FILE_UPLOADS_UNAVAILABLE: 'FILE_UPLOADS_UNAVAILABLE',
  /** The upload request must come from an authenticated web session */
  WEB_SESSION_REQUIRED: 'WEB_SESSION_REQUIRED',

  // ── Integrations ────────────────────────────────────────────────────
  /** The integration is missing or belongs to another chatroom */
  INTEGRATION_NOT_FOUND: 'INTEGRATION_NOT_FOUND',
  /** The integration is not a Telegram integration */
  INTEGRATION_WRONG_PLATFORM: 'INTEGRATION_WRONG_PLATFORM',
  /** The integration is disabled */
  INTEGRATION_DISABLED: 'INTEGRATION_DISABLED',
  /** The integration is missing its bot token or chat ID */
  INTEGRATION_NOT_CONFIGURED: 'INTEGRATION_NOT_CONFIGURED',
  /** Telegram rejected the message or could not be reached */
  TELEGRAM_SEND_FAILED: 'TELEGRAM_SEND_FAILED',

  // ── Conflict ────────────────────────────────────────────────────────
  /** Conflict (e.g. duplicate) */
  CONFLICT: 'CONFLICT',

  // ── Chatroom transfer (export / import) ─────────────────────────────
  /** An export page returned no rows but reported more work */
  EXPORT_PAGE_STALLED: 'EXPORT_PAGE_STALLED',
  /** `chatroom export`: the machine has more active workspaces than the scan cap */
  EXPORT_MACHINE_TOO_LARGE: 'EXPORT_MACHINE_TOO_LARGE',
  /** The export names a team structure this deployment does not know */
  IMPORT_UNKNOWN_TEAM_STRUCTURE: 'IMPORT_UNKNOWN_TEAM_STRUCTURE',
  /** A workspace working directory cannot be resolved on the target machine */
  IMPORT_INVALID_WORKING_DIR: 'IMPORT_INVALID_WORKING_DIR',
  /** The target machine id does not exist */
  IMPORT_MACHINE_NOT_FOUND: 'IMPORT_MACHINE_NOT_FOUND',
  /** The target machine belongs to another user */
  IMPORT_MACHINE_NOT_OWNED: 'IMPORT_MACHINE_NOT_OWNED',
  /** The import target chatroom is not in the importing state */
  IMPORT_TARGET_NOT_IMPORTING: 'IMPORT_TARGET_NOT_IMPORTING',
  /** An import chunk failed after it started writing */
  IMPORT_CHUNK_FAILED: 'IMPORT_CHUNK_FAILED',

  // ── Agent configuration (agents.applyConfig / agents.getAgentModelOptions) ──
  /** The role is not a member of the chatroom's team (or is the user role) */
  AGENT_CONFIG_ROLE_NOT_IN_TEAM: 'AGENT_CONFIG_ROLE_NOT_IN_TEAM',
  /** The requested team is not the chatroom's active team */
  AGENT_CONFIG_TEAM_MISMATCH: 'AGENT_CONFIG_TEAM_MISMATCH',
  /** No active workspace resolves for the role, or an explicit workspace is not active in this chatroom */
  AGENT_CONFIG_NO_WORKSPACE: 'AGENT_CONFIG_NO_WORKSPACE',
  /** The harness is not available on the role's machine */
  AGENT_CONFIG_HARNESS_UNAVAILABLE: 'AGENT_CONFIG_HARNESS_UNAVAILABLE',
  /** The model is not in the machine's catalog for that harness */
  AGENT_CONFIG_MODEL_UNAVAILABLE: 'AGENT_CONFIG_MODEL_UNAVAILABLE',
  /** The role's stored launch request is not a remote config (custom agent) */
  AGENT_CONFIG_NOT_REMOTE: 'AGENT_CONFIG_NOT_REMOTE',

  // ── Team switch admission gates ──────────────────────────────────────
  /** A team switch is waiting for the daemon to confirm its stop; starts, restarts and claims wait. */
  TEAM_SWITCH_IN_PROGRESS: 'TEAM_SWITCH_IN_PROGRESS',
  /** A switch preflight exceeded a bounded operation limit; no writes were performed. */
  AGENT_OPERATION_LIMIT: 'AGENT_OPERATION_LIMIT',

  // ── Machine backups ───────────────────────────────────────────────────
  /** The machine or the backup request does not exist for this caller */
  BACKUP_NOT_FOUND: 'BACKUP_NOT_FOUND',
  /** The requested filename is not a backup archive produced by the local stack */
  BACKUP_INVALID_FILENAME: 'BACKUP_INVALID_FILENAME',
  /** The machine already has an active download request for another file */
  BACKUP_REQUEST_ACTIVE: 'BACKUP_REQUEST_ACTIVE',
  /** The backup is larger than the 256 MiB upload limit */
  BACKUP_TOO_LARGE: 'BACKUP_TOO_LARGE',
  /** The stored copy is not ready to download */
  BACKUP_NOT_READY: 'BACKUP_NOT_READY',
  /** The confirmed byte count does not match the stored copy */
  BACKUP_SIZE_MISMATCH: 'BACKUP_SIZE_MISMATCH',
} as const satisfies Record<BackendErrorCode, BackendErrorCode>;

/**
 * Shape of a structured backend error for use with ConvexError.
 *
 * Usage in backend:
 * ```ts
 * throw new ConvexError<BackendError>({
 *   code: BACKEND_ERROR_CODES.PARTICIPANT_NOT_FOUND,
 *   message: 'Participant not found in chatroom',
 * });
 * ```
 *
 * Usage in CLI:
 * ```ts
 * if (error instanceof ConvexError) {
 *   const data = error.data as BackendError;
 *   if (FATAL_ERROR_CODES.includes(data.code)) process.exit(1);
 * }
 * ```
 */
export type BackendError = {
  code: BackendErrorCode;
  message: string;
  /** Optional list of field names involved in the error (e.g. BAD_REQUEST fields) */
  fields?: string[] | undefined;
};

/**
 * Error codes that should cause the CLI process to exit immediately.
 * These represent unrecoverable states where continuing would be pointless.
 */
export const FATAL_ERROR_CODES: readonly BackendErrorCode[] = [
  BACKEND_ERROR_CODES.PARTICIPANT_NOT_FOUND,
  BACKEND_ERROR_CODES.CHATROOM_NOT_FOUND,
  BACKEND_ERROR_CODES.SESSION_INVALID,
  BACKEND_ERROR_CODES.NOT_AUTHENTICATED,
  BACKEND_ERROR_CODES.UNAUTHORIZED,
  BACKEND_ERROR_CODES.FORBIDDEN,
  BACKEND_ERROR_CODES.ACCESS_DENIED,
  BACKEND_ERROR_CODES.AUTH_FAILED,
  BACKEND_ERROR_CODES.NO_GOOGLE_ACCOUNT,
  BACKEND_ERROR_CODES.GOOGLE_ACCOUNT_IN_USE,
  BACKEND_ERROR_CODES.USER_TYPE_MISMATCH,
  BACKEND_ERROR_CODES.INVALID_USER_TYPE,
  BACKEND_ERROR_CODES.FEATURE_DISABLED,
  // Sign-up is closed. No input changes that until an admin reopens it.
  BACKEND_ERROR_CODES.SIGNUP_DISABLED,

  // Breakout rooms
  BACKEND_ERROR_CODES.BREAKOUT_SESSION_NOT_PERMITTED,
  BACKEND_ERROR_CODES.BREAKOUT_COMMANDS_REQUIRED,
  BACKEND_ERROR_CODES.BREAKOUT_NESTED_NOT_ALLOWED,
  BACKEND_ERROR_CODES.BREAKOUT_HARNESS_UNSUPPORTED,
  BACKEND_ERROR_CODES.BREAKOUT_ROOM_RETIRED,
  BACKEND_ERROR_CODES.BREAKOUT_MACHINE_MISMATCH,
  BACKEND_ERROR_CODES.BREAKOUT_WORKSPACE_RESERVED,
  BACKEND_ERROR_CODES.BREAKOUT_FEATURE_UNAVAILABLE,
  BACKEND_ERROR_CODES.BREAKOUT_ROOM_EXPORT_UNSUPPORTED,
  BACKEND_ERROR_CODES.BREAKOUT_ROOM_NOT_FOUND,
] as const;

/**
 * Error codes that are non-fatal — the CLI logs a warning but continues running.
 * These represent transient or expected conditions (race conditions, stale data).
 */
export const NON_FATAL_ERROR_CODES: readonly BackendErrorCode[] = [
  // Context
  BACKEND_ERROR_CODES.CONTEXT_NOT_FOUND,
  BACKEND_ERROR_CODES.CONTEXT_RESTRICTED,

  // Not found (recoverable)
  BACKEND_ERROR_CODES.BACKLOG_ITEM_NOT_FOUND,
  BACKEND_ERROR_CODES.TASK_NOT_FOUND,
  BACKEND_ERROR_CODES.QUEUED_MESSAGE_NOT_FOUND,
  BACKEND_ERROR_CODES.ITEM_NOT_FOUND,
  BACKEND_ERROR_CODES.MESSAGE_NOT_FOUND,
  BACKEND_ERROR_CODES.CONTEXT_NOT_FOUND,
  BACKEND_ERROR_CODES.SAVED_COMMAND_NOT_FOUND,
  BACKEND_ERROR_CODES.RUN_NOT_FOUND,
  BACKEND_ERROR_CODES.COMMAND_NOT_FOUND,
  BACKEND_ERROR_CODES.ATTENDANCE_NOT_FOUND,
  BACKEND_ERROR_CODES.USER_NOT_FOUND,
  BACKEND_ERROR_CODES.NOT_FOUND,

  // Validation (recoverable with different input)
  BACKEND_ERROR_CODES.CONTENT_EMPTY,
  BACKEND_ERROR_CODES.REASON_EMPTY,
  BACKEND_ERROR_CODES.NAME_REQUIRED,
  BACKEND_ERROR_CODES.COMMAND_NAME_EMPTY,
  BACKEND_ERROR_CODES.COMMAND_NAME_DUPLICATE,
  BACKEND_ERROR_CODES.COMMAND_PROMPT_EMPTY,
  BACKEND_ERROR_CODES.SAVED_COMMAND_INVALID,
  BACKEND_ERROR_CODES.INVALID_CONTENT,
  BACKEND_ERROR_CODES.INVALID_ROLE,
  BACKEND_ERROR_CODES.INVALID_TASK,
  BACKEND_ERROR_CODES.INVALID_TASK_STATUS,
  BACKEND_ERROR_CODES.INVALID_ITEM,
  BACKEND_ERROR_CODES.INVALID_ITEM_STATUS,
  BACKEND_ERROR_CODES.INVALID_MESSAGE,
  BACKEND_ERROR_CODES.INVALID_PAGE,
  BACKEND_ERROR_CODES.INVALID_STATE,
  BACKEND_ERROR_CODES.INVALID_CONVERSION,
  BACKEND_ERROR_CODES.INVALID_STDIN_FORMAT,
  BACKEND_ERROR_CODES.INVALID_BOT_TOKEN,
  BACKEND_ERROR_CODES.INVALID_STATE_TRANSITION,
  BACKEND_ERROR_CODES.INVALID_RUN_STATE_TRANSITION,
  BACKEND_ERROR_CODES.TASK_INVALID_TRANSITION,
  BACKEND_ERROR_CODES.TASK_MISSING_REQUIRED_FIELD,
  BACKEND_ERROR_CODES.TASK_VALIDATION_FAILED,
  BACKEND_ERROR_CODES.BACKLOG_INVALID_TRANSITION,
  BACKEND_ERROR_CODES.BACKLOG_ITEM_WRONG_CHATROOM,
  BACKEND_ERROR_CODES.BACKLOG_ITEM_ALREADY_CLAIMED,
  BACKEND_ERROR_CODES.BACKLOG_MISSING_REQUIRED_FIELD,
  BACKEND_ERROR_CODES.BACKLOG_VALIDATION_FAILED,
  BACKEND_ERROR_CODES.SKILL_NOT_FOUND_OR_DISABLED,
  BACKEND_ERROR_CODES.MISSING_SPECIFICATION,
  BACKEND_ERROR_CODES.MISSING_STDIN,
  BACKEND_ERROR_CODES.UNKNOWN_PARAM,
  BACKEND_ERROR_CODES.VALIDATION_ERROR,
  BACKEND_ERROR_CODES.OUTPUT_CHUNK_TOO_LARGE,
  BACKEND_ERROR_CODES.TOO_MANY_COMMANDS,
  BACKEND_ERROR_CODES.COMMAND_NOT_DISCOVERED,
  BACKEND_ERROR_CODES.COMMAND_NOT_RUNNING,
  BACKEND_ERROR_CODES.RUN_WRONG_MACHINE,
  BACKEND_ERROR_CODES.COMMAND_TYPE_IMMUTABLE,
  BACKEND_ERROR_CODES.NOT_AUTHORIZED_MACHINE,
  BACKEND_ERROR_CODES.ATTENDANCE_DELETE_UNAUTHORIZED,

  // Git clone & workspace
  BACKEND_ERROR_CODES.INVALID_REPO_URL,
  BACKEND_ERROR_CODES.INVALID_WORKING_DIR,
  BACKEND_ERROR_CODES.UNKNOWN_TEAM_STRUCTURE,
  BACKEND_ERROR_CODES.MACHINE_NOT_FOUND,
  BACKEND_ERROR_CODES.MACHINE_ONLINE,
  BACKEND_ERROR_CODES.MACHINE_OFFLINE,
  BACKEND_ERROR_CODES.MACHINE_DELETION_IN_PROGRESS,
  BACKEND_ERROR_CODES.GIT_CLONE_REQUEST_NOT_FOUND,
  BACKEND_ERROR_CODES.GIT_CLONE_PATH_MISMATCH,

  // Workspace binding (recoverable: reload or switch instead)
  BACKEND_ERROR_CODES.WORKSPACE_ALREADY_BOUND,
  BACKEND_ERROR_CODES.WORKSPACE_SWITCH_CONFLICT,

  // Project roots
  BACKEND_ERROR_CODES.PROJECT_ROOT_DUPLICATE,
  BACKEND_ERROR_CODES.PROJECT_ROOT_NESTED,
  BACKEND_ERROR_CODES.PROJECT_ROOT_LIMIT_REACHED,
  BACKEND_ERROR_CODES.REPOSITORY_LEDGER_REQUEST_NOT_FOUND,

  // Bulk create
  BACKEND_ERROR_CODES.BULK_CREATE_LIMIT_EXCEEDED,

  // Folder browse
  BACKEND_ERROR_CODES.FOLDER_BROWSE_NOT_FOUND,
  BACKEND_ERROR_CODES.FOLDER_BROWSE_EXPIRED,
  BACKEND_ERROR_CODES.FOLDER_BROWSE_INVALID_PATH,
  BACKEND_ERROR_CODES.FOLDER_BROWSE_INVALID_LISTING,

  // Messages & chatrooms
  BACKEND_ERROR_CODES.CHATROOM_ID_REQUIRED,
  BACKEND_ERROR_CODES.CHATROOM_NOT_ACTIVE,
  BACKEND_ERROR_CODES.DUPLICATE_SNIPPET_REFERENCE,
  BACKEND_ERROR_CODES.EMPTY_CONTENT,
  BACKEND_ERROR_CODES.INVALID_REORDER_TARGET,
  BACKEND_ERROR_CODES.INVALID_SNIPPET_REFERENCE,
  BACKEND_ERROR_CODES.INVALID_TARGET_ROLE,
  BACKEND_ERROR_CODES.INVALID_TASK_ENVELOPE,
  BACKEND_ERROR_CODES.QUEUE_ITEM_NOT_IN_CHATROOM,
  BACKEND_ERROR_CODES.QUEUE_TOO_LARGE_TO_REORDER,
  BACKEND_ERROR_CODES.TOO_MANY_ATTACHMENTS,
  BACKEND_ERROR_CODES.NO_ACTIVE_TASK,

  BACKEND_ERROR_CODES.INVALID_PLAN,
  BACKEND_ERROR_CODES.INVALID_SUPERSEDES,
  BACKEND_ERROR_CODES.PLAN_NOT_FOUND,

  BACKEND_ERROR_CODES.INVALID_GROUNDING,
  BACKEND_ERROR_CODES.GROUNDING_NOT_FOUND,
  BACKEND_ERROR_CODES.GROUNDING_TOO_LONG,
  BACKEND_ERROR_CODES.GROUNDING_TITLE_MISSING,
  BACKEND_ERROR_CODES.GROUNDING_SECTION_MISSING,
  BACKEND_ERROR_CODES.GROUNDING_SECTION_ORDER,
  BACKEND_ERROR_CODES.GROUNDING_SECTION_EMPTY,
  BACKEND_ERROR_CODES.GROUNDING_FENCE_UNCLOSED,

  // Documents (caller-correctable: wrong kind, wrong role, wrong id, stale version, template)
  BACKEND_ERROR_CODES.INVALID_DOCUMENT_KIND,
  BACKEND_ERROR_CODES.INVALID_DOCUMENT_AUTHOR,
  BACKEND_ERROR_CODES.DOCUMENT_NOT_FOUND,
  BACKEND_ERROR_CODES.STALE_DOCUMENT_VERSION,
  BACKEND_ERROR_CODES.INVALID_PRD,
  BACKEND_ERROR_CODES.INVALID_PLAN_AUTHOR,

  // Scheduled prompts & standing instructions
  BACKEND_ERROR_CODES.CONTENT_TOO_LONG,
  BACKEND_ERROR_CODES.EMPTY_PROMPT,
  BACKEND_ERROR_CODES.INVALID_SCHEDULE,
  BACKEND_ERROR_CODES.LIFECYCLE_DISABLED,
  BACKEND_ERROR_CODES.NOTHING_TO_UPDATE,
  BACKEND_ERROR_CODES.SCHEDULE_FINISHED,
  BACKEND_ERROR_CODES.TITLE_REQUIRED,
  BACKEND_ERROR_CODES.TITLE_TOO_LONG,

  // Agentic queries & harnesses
  BACKEND_ERROR_CODES.HARNESS_SESSION_ALREADY_ASSOCIATED,
  BACKEND_ERROR_CODES.INVALID_HARNESS,
  BACKEND_ERROR_CODES.INVALID_RESULT,
  BACKEND_ERROR_CODES.INVALID_STATUS,
  BACKEND_ERROR_CODES.UNSUPPORTED_HARNESS_TYPE,

  // Machine commands & logs
  BACKEND_ERROR_CODES.LOG_OBSERVER_NOT_ACTIVE,
  BACKEND_ERROR_CODES.TAIL_TOO_LARGE,
  BACKEND_ERROR_CODES.NOT_AUTHORIZED,

  // Admin, invites & sign-up
  BACKEND_ERROR_CODES.INVALID_INPUT,
  BACKEND_ERROR_CODES.INTERNAL_ERROR,
  BACKEND_ERROR_CODES.INVITE_INVALID,
  BACKEND_ERROR_CODES.INVITE_EMAIL_MISMATCH,

  // Conflict
  BACKEND_ERROR_CODES.CONFLICT,
  BACKEND_ERROR_CODES.EMAIL_ALREADY_EXISTS,
  BACKEND_ERROR_CODES.ALREADY_CONNECTED,
  BACKEND_ERROR_CODES.CONNECT_ERROR,
  BACKEND_ERROR_CODES.UNSAFE_DISCONNECT,
  BACKEND_ERROR_CODES.CONFIGURATION_ERROR,
  BACKEND_ERROR_CODES.CHATROOM_NO_TEAM_ID,
  BACKEND_ERROR_CODES.TEAM_REQUIRED,

  // Integration
  BACKEND_ERROR_CODES.WEBHOOK_REGISTRATION_FAILED,
  BACKEND_ERROR_CODES.WEBHOOK_REMOVAL_FAILED,
  BACKEND_ERROR_CODES.INTEGRATION_NOT_FOUND,
  BACKEND_ERROR_CODES.INTEGRATION_WRONG_PLATFORM,
  BACKEND_ERROR_CODES.INTEGRATION_DISABLED,
  BACKEND_ERROR_CODES.INTEGRATION_NOT_CONFIGURED,
  BACKEND_ERROR_CODES.TELEGRAM_SEND_FAILED,
  BACKEND_ERROR_CODES.OAUTH_ERROR,
  BACKEND_ERROR_CODES.LOGIN_ERROR,

  // Workflow
  BACKEND_ERROR_CODES.WORKFLOW_REQUIRED,

  // Direct Harness Sessions
  BACKEND_ERROR_CODES.HARNESS_SESSION_INVALID_AGENT,
  BACKEND_ERROR_CODES.HARNESS_SESSION_INVALID_PROMPT,
  BACKEND_ERROR_CODES.HARNESS_SESSION_CLOSED,
  BACKEND_ERROR_CODES.HARNESS_SESSION_UNKNOWN_AGENT,

  // File attachments
  BACKEND_ERROR_CODES.FILE_ATTACHMENT_NOT_FOUND,
  BACKEND_ERROR_CODES.FILE_ATTACHMENT_INVALID_STATE,
  BACKEND_ERROR_CODES.FILE_ATTACHMENT_INVALID,
  BACKEND_ERROR_CODES.FILE_ATTACHMENT_TOO_LARGE,
  BACKEND_ERROR_CODES.FILE_ATTACHMENT_TYPE_NOT_ALLOWED,
  BACKEND_ERROR_CODES.FILE_ATTACHMENT_INVALID_FILENAME,
  BACKEND_ERROR_CODES.FILE_ATTACHMENT_EXCEEDS_QUOTA,
  BACKEND_ERROR_CODES.FILE_ATTACHMENT_LIMIT_EXCEEDED,
  BACKEND_ERROR_CODES.FILE_ATTACHMENT_TOO_MANY_PENDING,
  BACKEND_ERROR_CODES.FILE_ATTACHMENTS_REQUIRE_USER_TARGET,
  BACKEND_ERROR_CODES.FILE_UPLOADS_UNAVAILABLE,
  BACKEND_ERROR_CODES.WEB_SESSION_REQUIRED,

  // Chatroom transfer
  BACKEND_ERROR_CODES.EXPORT_PAGE_STALLED,
  BACKEND_ERROR_CODES.EXPORT_MACHINE_TOO_LARGE,
  BACKEND_ERROR_CODES.IMPORT_UNKNOWN_TEAM_STRUCTURE,
  BACKEND_ERROR_CODES.IMPORT_INVALID_WORKING_DIR,
  BACKEND_ERROR_CODES.IMPORT_MACHINE_NOT_FOUND,
  BACKEND_ERROR_CODES.IMPORT_MACHINE_NOT_OWNED,
  BACKEND_ERROR_CODES.IMPORT_TARGET_NOT_IMPORTING,
  BACKEND_ERROR_CODES.IMPORT_CHUNK_FAILED,

  // Agent configuration (recoverable with different input)
  BACKEND_ERROR_CODES.AGENT_CONFIG_ROLE_NOT_IN_TEAM,
  BACKEND_ERROR_CODES.AGENT_CONFIG_TEAM_MISMATCH,
  BACKEND_ERROR_CODES.AGENT_CONFIG_NO_WORKSPACE,
  BACKEND_ERROR_CODES.AGENT_CONFIG_HARNESS_UNAVAILABLE,
  BACKEND_ERROR_CODES.AGENT_CONFIG_MODEL_UNAVAILABLE,
  BACKEND_ERROR_CODES.AGENT_CONFIG_NOT_REMOTE,
  BACKEND_ERROR_CODES.TEAM_SWITCH_IN_PROGRESS,
  BACKEND_ERROR_CODES.AGENT_OPERATION_LIMIT,

  // Machine backups
  BACKEND_ERROR_CODES.BACKUP_NOT_FOUND,
  BACKEND_ERROR_CODES.BACKUP_INVALID_FILENAME,
  BACKEND_ERROR_CODES.BACKUP_REQUEST_ACTIVE,
  BACKEND_ERROR_CODES.BACKUP_TOO_LARGE,
  BACKEND_ERROR_CODES.BACKUP_NOT_READY,
  BACKEND_ERROR_CODES.BACKUP_SIZE_MISMATCH,

  // Breakout rooms
  BACKEND_ERROR_CODES.BREAKOUT_DOCKER_NOT_READY,
  BACKEND_ERROR_CODES.BREAKOUT_HARNESS_CREDENTIAL_MISSING,
  BACKEND_ERROR_CODES.BREAKOUT_MACHINE_OFFLINE,
  BACKEND_ERROR_CODES.BREAKOUT_RUNNING_CAP_REACHED,
  BACKEND_ERROR_CODES.BREAKOUT_ACTIVE_CAP_REACHED,
  BACKEND_ERROR_CODES.BREAKOUT_PARENT_NO_PRIMARY_WORKSPACE,
  BACKEND_ERROR_CODES.BREAKOUT_PARENT_ARCHIVED,
  BACKEND_ERROR_CODES.BREAKOUT_MACHINE_NOT_SEED_MACHINE,
] as const;

/**
 * Structured response from getPendingTasksForRole subscription.
 * Replaces thrown exceptions with typed responses the CLI can switch on.
 *
 * The backend never throws — it always returns one of these variants:
 *
 * - `tasks`: Pending/acknowledged tasks available for the role
 * - `no_tasks`: No tasks available, keep waiting
 * - `grace_period`: Recently acknowledged task within recovery window
 * - `superseded`: Another get-next-task process took over this role
 * - `reconnect`: Backend wants the CLI to restart its connection
 * - `error`: A structured error with a code, message, and fatality flag
 */
export type GetNextTaskResponse =
  | {
      type: 'tasks';
      tasks: {
        task: Record<string, unknown>;
        message: Record<string, unknown> | null;
      }[];
    }
  | { type: 'no_tasks' }
  | { type: 'grace_period'; taskId: string; remainingMs: number }
  | { type: 'superseded'; newConnectionId: string }
  | { type: 'reconnect'; reason: string }
  | {
      type: 'error';
      code: BackendErrorCode;
      message: string;
      fatal: boolean;
    };

/** @deprecated Use GetNextTaskResponse instead */
export type WaitForTaskResponse = GetNextTaskResponse;
