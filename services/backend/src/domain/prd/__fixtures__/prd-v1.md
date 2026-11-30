# PRD: typed document contract

## Summary

- Specialist substance moves into versioned documents the coordinator cites by id.

## Problem statement

- Today a specialist decision exists only inside handoff prose, so every package restates it.

## Requirements

### R1 — Publish a typed document

- `documents.publish` stores the document kind and the author role.
- A role outside the kind's author matrix is refused.

### R2 — Resolve a document by id

- `documents.get` resolves a document version, a plan id and a grounding id.
- A revised document reports `stale` when the cited version is not the latest.

### R3 — Keep plans architect-only

- `plan publish` refuses every role except the architect.

## In scope

- The backend document contract and its read façade.

## Out of scope

- None observed.

## Consistency with existing functionality

- `chatroom_artifacts` keeps its version history and its access rule.

## UI and UX review

- No UI surface: no uiux-engineer design needed.

## Product decisions made

- Documents version in place; plans keep `--supersedes`.

## Open questions for the user

- None observed.
