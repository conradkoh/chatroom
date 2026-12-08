import {
  defaultDocumentKindForRole,
  type DocumentKind,
} from '../../../src/domain/entities/document';
import { cliCommand } from '../command-surface';
import { documentPublishCommand, documentReadCommand, documentReviseCommand } from './command';

/**
 * The one precedence statement every prompt that resolves a conflict renders.
 * `cli` is the invocation the revise example uses, so the example always names
 * the same `chatroom` token as every other emitted command.
 */
export function getDocumentPrecedenceLine(cli: string): string {
  return `Precedence is by kind, never by prose: user message > \`prd\` > plan > \`design\` | \`ux-design\` > the package scope. \`research\` is evidence, never authority. \`coding-standards-audit\` is evidence, never authority. \`review\` findings report defects and create no requirement. A \`note\` is a record, never an authority: it decides no scope, design, or requirement. A lower-authority document that must contradict a higher one records the conflict in its own decisions section. The coordinator then asks the higher-authority owner for a revision with \`${cliCommand(cli, 'document', 'revise')}\`.`;
}

export interface DocumentGuidanceParams {
  cli: string;
  chatroomId?: string | undefined;
  role: string;
  /** Defaults to `defaultDocumentKindForRole(role)`. */
  kind?: DocumentKind | undefined;
  /**
   * Replaces the default "publish it even when the request did not name one"
   * sentence. Use it when the kind is conditional, such as the verifier's audit.
   */
  publishCondition?: string | undefined;
}

/** The publish-before-handoff sentence; a condition replaces the unconditional default. */
function getPublishSentence(kind: DocumentKind, publishCondition?: string): string {
  const condition = publishCondition ?? 'Publish it even when the request did not name one.';
  return `Publish this as your \`${kind}\` document BEFORE you run \`handoff\`, because publishing needs an active task. ${condition} Write the body below to a file and run:`;
}

/** Publish-before-handoff paragraph, then the concrete command, then the revise/view-template sentence. */
export function getDocumentPublishGuidance(params: DocumentGuidanceParams): string {
  const { cli, role } = params;
  const chatroomId = params.chatroomId ?? '<chatroom-id>';
  const kind = params.kind ?? defaultDocumentKindForRole(role);
  const publishCommand = documentPublishCommand({ cli, chatroomId, role, kind });
  const reviseCommand = documentReviseCommand({ cli, chatroomId, role });
  const viewTemplateCommand = cliCommand(cli, 'document', `view-template --kind ${kind}`);
  const viewTemplateHint =
    kind === 'prd'
      ? `\`${viewTemplateCommand}\` for the PRD skeleton the publisher checks`
      : `\`${viewTemplateCommand}\` for the \`${kind}\` template the publisher checks`;

  return [
    getPublishSentence(kind, params.publishCondition),
    ['```bash', publishCommand, '```'].join('\n'),
    `It prints \`Cite as: <documentId>@<version>\`; cite exactly that string in the handoff. Use \`${reviseCommand}\` when the owner asks you to update it, and ${viewTemplateHint}.`,
  ].join('\n\n');
}

/**
 * The document body intro: this block is what gets published.
 * @param reader Who reads the document. It starts a sentence, so use the sentence-initial form, for example `The coordinator`.
 */
export function getDocumentBodyIntro(_kind: DocumentKind, reader = 'The entry point'): string {
  return `The document body — publish this, then cite its id. ${reader} reads it by id and never needs it repeated:`;
}

/** The short handoff body: Summary + Document ids + Escalation items. */
export function getDocumentHandoffBody(params: {
  kind: DocumentKind;
  summaryPrompt: string;
  /** Rendered after `## Document ids`, for example the delivery-report relay. */
  relayBlock?: string | undefined;
  /** Who the document governs for. Defaults to `the entry point`. */
  reader?: string | undefined;
}): string {
  const { kind, summaryPrompt } = params;
  const reader = params.reader ?? 'the entry point';

  return [
    'The handoff body — this is the whole message. The substance is in the document:',
    [
      '```markdown',
      '## Summary',
      `<${summaryPrompt}>`,
      '',
      '## Document ids',
      `- \`<documentId>@<version>\` — \`${kind}\` — <what it governs for ${reader}>`,
      ...(params.relayBlock ? ['', params.relayBlock] : []),
      '',
      '## Escalation items',
      "<each item that meets the escalation criteria, as it appears in the document's own question section; or `None observed.`>",
      '```',
    ].join('\n'),
  ].join('\n\n');
}

/** Read cited documents by id, with the staleness rule and the precedence line. */
export function getDocumentReadGuidance(params: {
  cli: string;
  chatroomId?: string | undefined;
  documentIdPlaceholder?: string | undefined;
}): string {
  const readCommand = documentReadCommand({
    cli: params.cli,
    chatroomId: params.chatroomId,
    documentId: params.documentIdPlaceholder ?? '<documentId>',
  });

  return `- **Read each cited document before you act on it:** \`${readCommand}\`. The command prints \`⚠ Revised since the package: version <n>\` when the document changed after the package was written. Read it again and follow the latest version. ${getDocumentPrecedenceLine(params.cli)}`;
}
