/**
 * Command generators for the `document` CLI group.
 *
 * Single source of truth for every `chatroom document …` example and actual
 * command, mirroring `cli/plan/command.ts`. Consumed by `cli/document/guidance.ts`
 * and the specialist role bodies/handoff templates.
 */

import { cliCommand } from '../command-surface';

export interface DocumentPublishParams {
  cli?: string | undefined;
  chatroomId?: string | undefined;
  role?: string | undefined;
  kind?: string | undefined;
  fromFile?: string | undefined;
}

export interface DocumentReviseParams {
  cli?: string | undefined;
  chatroomId?: string | undefined;
  role?: string | undefined;
  documentId?: string | undefined;
  fromFile?: string | undefined;
}

export interface DocumentReadParams {
  cli?: string | undefined;
  chatroomId?: string | undefined;
  documentId?: string | undefined;
  /** Version the package cited; printed as `--expect-version <n>`. */
  expectVersion?: string | undefined;
}

function valueOrDefault(value: string | undefined, fallback: string): string {
  return value ?? fallback;
}

/** Placeholders for the values a caller did not supply; the example never carries the env prefix. */
function commandDefaults(params: {
  cli?: string | undefined;
  chatroomId?: string | undefined;
  role?: string | undefined;
}): { cli: string; chatroomId: string; role: string } {
  return {
    cli: valueOrDefault(params.cli, 'chatroom'),
    chatroomId: valueOrDefault(params.chatroomId, '<chatroom-id>'),
    role: valueOrDefault(params.role, '<role>'),
  };
}

export function documentPublishCommand(params: DocumentPublishParams = {}): string {
  const { cli, chatroomId, role } = commandDefaults(params);
  const kind = valueOrDefault(params.kind, '<kind>');
  const fromFile = valueOrDefault(params.fromFile, '<path>');
  return cliCommand(
    cli,
    'document',
    `publish --chatroom-id="${chatroomId}" --role="${role}" --kind ${kind} --from-file ${fromFile}`
  );
}

export function documentReviseCommand(params: DocumentReviseParams = {}): string {
  const { cli, chatroomId, role } = commandDefaults(params);
  const documentId = valueOrDefault(params.documentId, '<documentId>');
  const fromFile = valueOrDefault(params.fromFile, '<path>');
  return cliCommand(
    cli,
    'document',
    `revise --chatroom-id="${chatroomId}" --role="${role}" --document-id "${documentId}" --from-file ${fromFile}`
  );
}

export function documentReadCommand(params: DocumentReadParams = {}): string {
  const cli = valueOrDefault(params.cli, 'chatroom');
  const chatroomId = valueOrDefault(params.chatroomId, '<chatroom-id>');
  const documentId = valueOrDefault(params.documentId, '<documentId>');
  const expectVersion = valueOrDefault(params.expectVersion, '<n>');
  return cliCommand(
    cli,
    'document',
    `read --chatroom-id="${chatroomId}" --document-id "${documentId}" --expect-version "${expectVersion}"`
  );
}
