# Convex subscribers (v2 daemon)

**Inbound only.** Map Convex transport payloads → `InboundEvent`, then call `onEvent`.

This folder keeps the pending-row subscribers. The machine command inbox moved to
`inbound/command-inbox/machine-command-inbox.ts`. The pending-row subscribers move
to `inbound/pending-rows/` in a later step.

## Belongs here

- `startXxxSubscriber(deps, onEvent: (e: InboundEvent) => void): { stop(): void }`
- Normalization from Convex row shapes to entity/event types
- Wiring to `infrastructure/incremental-sync/` for long-lived feeds

## Does not belong here

| Kind                   | Home instead                   |
| ---------------------- | ------------------------------ |
| Business decisions     | `domain/usecase/`              |
| Outbound mutations     | `convex/publishers/`           |
| Registry orchestration | `entry/subscriber-registry.ts` |

## Stub files (scaffold)

| File                       | Legacy direction                                                                                                                                                                                    | Status      |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `command-events.ts`        | `daemon-start/command-loop.ts`                                                                                                                                                                      | **done**    |
| `agentic-query-session.ts` | `daemon-start/agentic-query/`                                                                                                                                                                       | **done**    |
| `agentic-query-prompt.ts`  | `daemon-start/agentic-query/prompt-subscriber.ts`                                                                                                                                                   | **done**    |
| `enhancer-job.ts`          | `daemon-start/enhancer/job-subscriber.ts`                                                                                                                                                           | **done**    |
| `git-request.ts`           | `daemon-start/git-subscription.ts`                                                                                                                                                                  | **done**    |
| `file-tree-request.ts`     | `daemon-start/file-tree-subscription.ts`                                                                                                                                                            | **done**    |
| `file-content-request.ts`  | `daemon-start/file-content-subscription.ts`                                                                                                                                                         | **done**    |
| `file-write-request.ts`    | `daemon-start/file-write-subscription.ts`                                                                                                                                                           | **done**    |
| `workspace-list.ts`        | Removed: `workspace-list-subscription.ts` was replaced by the `WorkspaceService` activity source (`packages/cli/src/daemon/services/workspace-service/infrastructure/workspace-activity-source.ts`) | **removed** |
| `command-run.ts`           | `daemon-start/` command run feeds                                                                                                                                                                   | **done**    |
