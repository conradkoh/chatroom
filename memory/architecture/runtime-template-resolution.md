---
type: decision-log
title: Runtime template resolution
description: CLI template commands call one public Convex query and fall back to the bundled renderer. Template edits reach every resolver-enabled CLI with no rebuild.
tags: [cli, templates, convex, prompts, fallback, contract]
status: active
---

# Runtime template resolution

## Context

The published CLI bundled the handoff, document, plan, and grounding renderers at build time. A template edit needed a new `chatroom-cli` release. The backend already owned the canonical prompt text, but only agent launch and task delivery read it at runtime. Five static commands and the `guidelines` command group printed a build-time copy instead.

## Invariant

Each template command calls `api.prompts.templates.getCliTemplate` first. The backend performs every substitution and returns final text. A transport failure, a timeout, a malformed response, or an older backend prints the bundled text with one stderr warning. A backend `invalid` result prints the backend message and exits 1; it never prints stale bundled text.

## Decisions

1. **One public query.** `services/backend/convex/prompts/templates.ts` dispatches one id to the existing pure renderers. It takes no session argument, reads no chatroom row, and writes nothing. Public read precedent: `convex/guidelines.ts`.
2. **Selectors only.** `CliTemplateRequest` carries a template id and optional role, team, kind, CLI, and integration selectors. It carries no chatroom id, conversation text, or user data. The backend keeps all prompt text.
3. **Contract version.** `services/backend/prompts/cli/templates/contract.ts` defines `CLI_TEMPLATE_CONTRACT_VERSION`, `CLI_TEMPLATE_IDS`, the request, and the response union. A breaking change to an id's parameter meaning needs a new id. The backend keeps the old id until the minimum supported CLI version passes.
4. **One CLI port.** `packages/cli/src/infrastructure/templates/cli-template-resolver.ts` owns the 3000 ms timeout, the kill switch, the fallback, and the error classification. Tests substitute `CliTemplateBackend`. `convex-template-backend.ts` is the only module that knows the Convex function reference.
5. **Bundled renderer stays.** It adds no second copy of the template text; the renderer was already in the bundle. The fallback covers offline use, an older backend, and a partial rollout. Removing the renderer would break the five commands whenever Convex is unreachable.
6. **No cache on disk.** A cache would hide backend edits and would break the no-rebuild outcome. Every command reads the current backend text.
7. **Public reference documents.** `chatroom guidelines view` and `chatroom guidelines list` no longer require a session. `composeGuidelines` in `services/backend/prompts/review-guidelines/index.ts` is the one composition for the text. A backend failure prints the bundled composition with one warning.
8. **Kill switch.** `CHATROOM_TEMPLATE_SOURCE=bundled` forces local rendering and makes no query. The default is `backend`.

## Guards

- The public query has no session argument and no chatroom data. `services/backend/convex/prompts/templates.spec.ts` pins each rendered id and the `invalid` and `none` results.
- The CLI never removes the bundled renderer. `print-resolved-template.ts` requires one for every id.
- The team isolation guard is unchanged. The query passes `teamId` and calls the existing registry path. It adds no cross-team import.
- The prompt-agnostic guard is unchanged. This decision changes transport only, not prompt text.

## Consequences

- A template edit reaches every CLI that contains the resolver, with no rebuild.
- A CLI installed before this change has no resolver. It needs one `chatroom update` to receive the new path.
- A new document kind still needs a CLI release, because the local `publishableKind` check owns the accepted kinds.
- `chatroom document view-project-stability-pyramid` and the `chatroom init` Section 6 text stay bundled. Their sources are a repository file and an offline-first path.

## Related

- [Per-team prompt isolation](/architecture/team-prompt-isolation.md) — team-owned templates and the registry the query calls.
- [Writing standard in prompts](/architecture/writing-standard-in-prompts.md) — prompt prose stays in rendered prompts.
- [Typed document artifacts](/architecture/document-artifacts.md) — document kinds and the CLI pre-check.
