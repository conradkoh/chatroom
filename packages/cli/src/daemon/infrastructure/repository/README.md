# Repository layer (daemon module)

SQLite repositories backed by Drizzle ORM. Each repository owns one database
file: its schema DDL array, its connection opener, and all reads and writes.
Callers use repository interfaces, not `DatabaseSync`.

## Repository folders

| Folder                                                          | Database files                                                        | Tables                                                                                                                                      | Public contract                                                                                                 |
| --------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `persistence/`                                                  | `events.sqlite`                                                       | `schema_meta`, `outbound_events`, `outbox`                                                                                                  | `createPersistenceStore`, `PersistenceStore`, `createHarnessStreamRepository`                                   |
| `inbox-state/`                                                  | `inboxes.sqlite`                                                      | `schema_meta`, `inbox_state`                                                                                                                | `createInboxStateStore`, `InboxStateStore`, `resolveInboxDbPath`                                                |
| `fifo-outbox/`                                                  | `outbox-agent-lifecycle.sqlite`, `outbox-file-tree-delta.sqlite`      | `schema_meta`, `fifo_outbox_entries`                                                                                                        | `openDurableFifoQueueStore`, `DurableFifoQueueStore`                                                            |
| `coalescing-outbox/`                                            | `outbox-workspace-state.sqlite`, `outbox-file-tree-checkpoint.sqlite` | `schema_meta`, `coalescing_outbox_entries`, `coalescing_outbox_quarantine`                                                                  | `openDurableCoalescingStateStore`, `DurableCoalescingStateStore`                                                |
| `log/`                                                          | `logs.sqlite`                                                         | `schema_meta`, `log_entries`, `event_stream_entries`                                                                                        | `createLogRepository`, `LogRepository`, `createLogServer`, `LogServer`, `openLogDatabase`                       |
| `services/task-service/infrastructure/repository/task-state/`   | `task-state.sqlite`                                                   | `task_state_tasks`, `task_state_tombstones`, `task_state_attempts`, `task_state_markers`, `task_state_meta`, `task_state_projection_outbox` | `createTaskStateRepository`; the port and policy live in `daemon/infrastructure/inbox/task-state-repository.ts` |
| `services/task-service/infrastructure/repository/task-handoff/` | `task-handoffs.sqlite`                                                | `task_handoffs`                                                                                                                             | `createTaskHandoffRepository`, `TaskHandoffRepository`                                                          |

`sqlite/drizzle-client.ts` holds the shared `SqliteConnection` type, the Node.js
capability guard, and the Drizzle client factory. `sqlite/open-sqlite-connection.ts`
opens a database file, runs PRAGMAs and DDL, and returns the shared connection.

## Rules

- Own reads and writes in the repository folder. Do not split write paths into
  another adapter folder.
- Declare the DDL arrays and module-specific Drizzle table definitions in `schema.ts`.
  The shared `schema_meta` table and `version` row write live in `sqlite/schema-meta.ts`.
- Shared outbox row columns live in `sqlite/outbox-columns.ts`.
- Open `DatabaseSync`, run PRAGMAs, and run the DDL arrays only in `open-*.ts`.
- Keep the frozen DDL strings and `schema_meta` versions unchanged. Do not add
  Drizzle Kit files or a `.sql` migration folder.
- Create one Drizzle client per opened `DatabaseSync`. Do not use the relational
  `db.query` API.
- Keep the synchronous store contracts synchronous. Keep `TaskHandoffRepository`
  promise-returning.
- `architecture/sql-boundary.test.ts` enforces the raw-SQL boundary.
  `architecture/persistence-schema-compatibility.test.ts` proves on-disk
  compatibility against frozen pre-refactor DDL databases.

## Does not belong here

| Kind            | Home instead                                                   |
| --------------- | -------------------------------------------------------------- |
| Domain types    | `domain/entities/`                                             |
| Repository port | `infrastructure/inbox/task-state-repository.ts` for task state |
| Socket handlers | `infrastructure/socket/`                                       |
