// fallow-ignore-file unused-file
// The five template commands import this module in the next commit.
/**
 * Convex adapter for the CLI template resolver port.
 *
 * This is the only module that knows the Convex function reference. It uses
 * the unauthenticated client, which honours `CHATROOM_CONVEX_URL`, so the
 * template commands keep working with no auth and no chatroom id.
 */

import type {
  CliTemplateRequest,
  CliTemplateResponse,
} from '@workspace/backend/prompts/cli/templates/contract.js';
import type { FunctionArgs } from 'convex/server';

import type { CliTemplateBackend, CliTemplateSource } from './cli-template-resolver.js';
import { api } from '../../api.js';
import { getErrorMessage } from '../../utils/convex-error.js';
import { getConvexClient } from '../convex/client.js';

/** The longest transport message printed before the fallback; one line only. */
const MAX_WARNING_LENGTH = 240;

export function createConvexTemplateBackend(): CliTemplateBackend {
  return {
    fetchTemplate: async (request: CliTemplateRequest): Promise<CliTemplateResponse> => {
      const client = await getConvexClient();
      // The wire contract marks optional selectors as `string | undefined`; the
      // generated Convex args omit explicit `undefined`. Both describe the same
      // runtime shape, so narrow at this one boundary.
      const args = request as FunctionArgs<typeof api.prompts.templates.getCliTemplate>;
      return (await client.query(
        api.prompts.templates.getCliTemplate,
        args
      )) as CliTemplateResponse;
    },
  };
}

/** `CHATROOM_TEMPLATE_SOURCE=bundled` skips the backend call. */
export function getCliTemplateSource(): CliTemplateSource {
  return process.env.CHATROOM_TEMPLATE_SOURCE === 'bundled' ? 'bundled' : 'backend';
}

/** Print one bounded stderr warning when the bundled copy is used. */
export function warnBundledTemplateFallback(reason: unknown): void {
  const firstLine = getErrorMessage(reason).split('\n')[0] ?? '';
  const message =
    firstLine.length > MAX_WARNING_LENGTH
      ? `${firstLine.slice(0, MAX_WARNING_LENGTH)}…`
      : firstLine;
  console.error(`⚠️  Using the bundled template: ${message}`);
}
