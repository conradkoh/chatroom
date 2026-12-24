---
type: decision-log
title: Daemon SQLite Drizzle repository layer
description: Drizzle ORM owns daemon SQLite queries; each database has one repository folder that owns its schema, opener, reads, and writes.
tags: [daemon, sqlite, drizzle, repository, persistence]
status: active
---

# Daemon SQLite Drizzle repository layer

## Decision

Use Drizzle ORM with the synchronous `drizzle-orm/node-sqlite` driver over Node's
built-in `node:sqlite`. Pin `drizzle-orm@1.0.0-rc.6` exactly in
`packages/cli/package.json` dependencies. Set `engines.node` to `>=22.16.0`,
because the driver calls `StatementSync.setReturnArrays`. The shared
`repository/sqlite/drizzle-client.ts` probes that method and throws a clear
Node.js floor error.

Do not use a native SQLite module, Drizzle Kit, `drizzle.config.ts`, Drizzle
`migrate()`, or a `.sql` migration folder. The published CLI tarball ships no
`.sql` files.

## Repository layout

Seven repository folders own the nine SQLite files and fifteen tables:

- Shared under `daemon/infrastructure/repository/`: `persistence/` (`events.sqlite`),
  `inbox-state/` (`inboxes.sqlite`), `fifo-outbox/` (`outbox-agent-lifecycle.sqlite`,
  `outbox-file-tree-delta.sqlite`), `coalescing-outbox/` (`outbox-workspace-state.sqlite`,
  `outbox-file-tree-checkpoint.sqlite`), and `log/` (`logs.sqlite`).
- Task-service-scoped under `daemon/services/task-service/infrastructure/repository/`:
  `task-state/` (`task-state.sqlite`) and `task-handoff/` (`task-handoffs.sqlite`).

Each folder holds `schema.ts` (frozen DDL arrays and Drizzle tables), `open-*.ts`
(connection opener), the repository or store module, and an `index.ts` barrel.
Repository adapters own reads and writes. Callers do not receive a raw
`DatabaseSync`. The task-state port and shared policy stay in
`daemon/infrastructure/inbox/task-state-repository.ts`.

## Raw-SQL boundary

Only `repository/**/schema.ts` and `repository/**/open-*.ts` may contain raw SQL.
`open-*.ts` opens `DatabaseSync`, runs PRAGMAs, and runs the DDL arrays.
`repository/sqlite/drizzle-client.ts` runs one `SELECT 1` capability probe
before it wraps the connection; it touches no application table.
`packages/cli/src/daemon/architecture/sql-boundary.test.ts` enforces the
boundary and proves its scanner with synthetic violations.

## Open-time rules

- `persistence` and `inbox-state` write `schema_meta.version = '1'`.
- `log` sets `journal_mode = WAL`, `busy_timeout = 5000`, and
  `synchronous = NORMAL`, runs the DDL, and writes `schema_meta.version = '3'`.
- `fifo-outbox` resets `in_flight` rows to `pending` with `updated_at = Date.now()`.
  It writes no `schema_meta.version`.
- `coalescing-outbox` resets `in_flight` rows to `pending` without a timestamp.
  It writes no `schema_meta.version`.
- `task-state` migrates `task_state_meta.schema_version` from version 1 or 2 to
  version 3: it rebuilds tasks keyed by task id, drops `closed` rows and
  tombstones, and converts the ordered projection outbox to the `(task_id, revision)`
  dirty set. It creates no `schema_meta`.
- `task-handoff` runs the DDL only. It creates no `schema_meta`.

## Contracts

- Keep `TaskStateRepository`, `InboxStateStore`, `PersistenceStore`,
  `DurableFifoQueueStore`, `DurableCoalescingStateStore`, and `LogRepository`
  synchronous. Keep `TaskHandoffRepository` promise-returning.
- `LogServer.repository` replaces `LogServer.db`. `createLogServer` opens the
  database once and passes the repository to callers.
- Create one Drizzle client per opened `DatabaseSync`. Do not use the relational
  `db.query` API.
- Use `sql` fragments only for `rowid`, `sqlite_master` lookups, migration DDL,
  `MAX`, `attempts + 1`, `json_extract`, and index declarations.

## Proof

`packages/cli/src/daemon/architecture/persistence-schema-compatibility.test.ts`
creates each legacy database from frozen pre-refactor DDL text and opens it
through the refactored repositories. It asserts identical reads, open-time
repair and reset, `sqlite_master`, `schema_meta`, raw written columns, and
Drizzle schema parity. Re-run this suite after each Drizzle version bump.

## Consequences

- The published CLI gains a prerelease runtime dependency and requires Node.js
  22.16.0 or newer.
- The CLI keeps `node:sqlite` and adds no native SQLite module.
- On-disk schemas, indexes, `schema_meta` versions, and file paths stay
  unchanged.
