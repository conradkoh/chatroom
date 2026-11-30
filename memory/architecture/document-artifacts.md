---
type: decision-log
title: Typed document artifacts
description: One typed kind on chatroom artifacts, six publishable kinds with an author matrix, <id>@<version> citations, a precedence rule, and the specifier's authority boundary.
tags: [chatroom, documents, prd, plan, trio, coordinator, specifier, cli]
status: active
---

# Typed document artifacts

## Context

The handoff message was the only carrier of specialist substance. A specialist wrote its decision into the handoff body, the coordinator read that body and re-expressed every decision in its own package, and the specifier then guessed whatever the re-expression left out. That re-expression is where unowned behaviour appeared: a coordinator that restates a decision can also quietly re-author it. A fresh session has no memory of the earlier handoff, so the substance has to live somewhere the next role can read by id.

## Decisions

1. **One table plus a `kind` discriminator.** A document is a `chatroom_artifacts` row with `kind: 'prd' | 'design' | 'ux-design' | 'research' | 'review' | 'note'` and `authorRole`, both optional so legacy rows read as `kind: 'note'` and `authorRole: 'unknown'`. A new table or a message type was rejected because artifacts already have a stable group identity and in-place versioning.
2. **The six kinds and the author matrix.** `prd` → product-manager only; `design` → architect and prompt-engineer; `ux-design` → uiux-engineer; `research` → researcher and triage; `review` → reviewer and verifier; `note` → any agent role. `DOCUMENT_AUTHORS` and `isDocumentAuthor` in `services/backend/src/domain/entities/document.ts` are the single source; the backend publish and revise guards and the CLI pre-check both read it; `user` is never an author.
3. **Plan and grounding stay message types.** They have timeline rendering, phase semantics and immutable-observation semantics that a migration would regress; they are only _read_ through the same façade, which is why `DOCUMENT_READ_KINDS` adds `plan` and `grounding` and `DOCUMENT_KINDS` does not.
4. **The single read façade.** `chatroom document read --document-id [--expect-version]` resolves an artifact (any version id resolves to the latest), a plan or a grounding; `read-many` and `list` serve the same need. Two publish paths remain (`document publish`, `plan publish`) because a document revision is a new version of the same group while a plan revision is a new id.
5. **The `<id>@<version>` citation.** The coordinator compiles a package by citing `<documentId>@<version>` (and `<planId>#Pn` for plan phases) under `## Documents`; nothing is attached, because attachments do not reach a fresh session's prompt. `--expect-version` is what makes a post-package revision visible (`⚠ Revised since the package: version <n>`); the reader re-reads and follows the latest.
6. **The precedence rule.** user message > `prd` > plan > `design` | `ux-design` > package scope; `research` is evidence, never authority; `review` findings report defects and create no requirement; a `note` is a record, never an authority: it decides no scope, design or requirement; a lower-authority document that must contradict a higher one records the conflict in its own decisions section, and the coordinator asks the higher-authority owner for a revision.
7. **The specifier's autonomy boundary.** It decides alone file layout, module and symbol names, internal interfaces, test mechanics, implementation order inside the package, and any technical choice a cited document leaves open. It hands back to the coordinator when it would change a PRD outcome or acceptance, a design's public contract or visible behaviour, scope outside the PRD's `## In scope`, or when cited documents conflict.
8. **The revision model.** Documents revise in place (`chatroom document revise`, new version, same group and author); plans revise with `--supersedes` into a new id; groundings are immutable. Only the role that published a document may revise it: a sender that differs from the row's `authorRole` is refused (`INVALID_DOCUMENT_AUTHOR`), and the kind's author matrix still applies. A legacy row recorded no author, so it keeps the matrix as its only check. A revise of a superseded version is refused (`STALE_DOCUMENT_VERSION`); a concurrent revise can no longer create two latest rows because the mutation patches `isLatest` and inserts the next version in one write.
9. **No migration.** `kind` and `authorRole` are optional; legacy rows default at read time; there is no backfill, no new table and no purge migration.
10. **The transfer `copy` rules.** `chatroom_artifacts.kind` and `.authorRole` are classified `copy` in `services/backend/src/domain/usecase/chatroom-transfer/registry.ts`, so an exported chatroom round-trips its document kinds.
11. **A PRD is machine-checked.** `parsePrd` validates the nine sections in order and requirement ids `R1…Rn`; the publisher refuses an invalid PRD with `INVALID_PRD` and line-numbered errors, so a package can cite `R<n>` without the coordinator restating it.
12. **Documents announce themselves as timeline rows.** `publishDocument` and `reviseDocument` also insert one `type: 'document'` message row in the same mutation: the artifact version id, group id, version, kind and a label derived from the content at write time (first unfenced H1, else the filename stem, 80-character word-boundary truncation), plus a two-line `content` that is the label and `Cite as: <documentId>@<version>` — never the body. The row is task-free, has no `targetRole` and no attachments, and leaves `lastActivityAt` and unread status alone, exactly like `publishPlan`/`publishGrounding`; the message type is the only new vocabulary (`MESSAGE_TYPES`), and the five columns are optional because the table is shared. The label is frozen per version, so a revise writes a new row and every earlier row keeps its own label. The five fields are `ref`/`copy` classified in the transfer registry; the exported row's `content` keeps the source deployment's citation text verbatim, so an imported room shows a historical citation rather than a rewritten one.

## Consequences

- Prompts render kind literals from the entity and never restate the author matrix (see [Per-team prompt isolation](/architecture/team-prompt-isolation.md)).
- The coordinator's package body carries citations, not decisions; the specifier reads each cited document before it briefs.
- The webapp reads documents through `documents.list`/`documents.get` for the body and `artifacts.getVersions` for a version chain; the `artifact` CLI group is gone. `artifacts.get`, `getMany` and `listByChatroom` have no webapp caller any more (`ArtifactRenderer.tsx`, their only consumer, was unreachable and is deleted), and they remain only for the reserved `attachedArtifactIds` path, which still has no renderer.
- A document version leaves one timeline row; the body is still read only through `documents.get`, and no migration backfills rows for documents published earlier.
