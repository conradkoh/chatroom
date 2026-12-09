/**
 * Public query that renders one CLI template on the running backend.
 *
 * The five static CLI template commands call this query first, and so do
 * `chatroom init` and `chatroom get-next-task`. The CLI keeps its bundled
 * renderer as the offline fallback. This module is the only dispatch between
 * the wire contract and the existing pure renderers, so the backend remains the
 * single source of template text.
 *
 * Constraints:
 * - Read-only and public: no session argument, no chatroom row, no writes.
 * - Calls the existing renderers unchanged. Do not copy template text here.
 */

import { v } from 'convex/values';

import { viewDocumentTemplate } from '../../prompts/cli/document/view-template';
import { getNextTaskGuidance, getNextTaskReminder } from '../../prompts/cli/get-next-task/reminder';
import { viewGroundingTemplate } from '../../prompts/cli/grounding/view-template';
import { viewHandoffTemplate } from '../../prompts/cli/handoff/view-template';
import { listHandoffTemplatesCommand } from '../../prompts/cli/handoff-templates/list-templates';
import { HandoffTemplatePairError } from '../../prompts/cli/handoff-templates/pair';
import { getInitSection6Template } from '../../prompts/cli/init/section6-template';
import { viewPlanTemplate } from '../../prompts/cli/plan/view-template';
import {
  CLI_TEMPLATE_CONTRACT_VERSION,
  CLI_TEMPLATE_IDS,
  type CliTemplateId,
  type CliTemplateRequest,
  type CliTemplateResponse,
} from '../../prompts/cli/templates/contract';
import { toLiteralValidators } from '../../src/domain/entities/_shared/v-literals-of';
import { query } from '../_generated/server';

type CliTemplateParams = Omit<CliTemplateRequest, 'id'>;

const ok = (text: string): CliTemplateResponse => ({
  contractVersion: CLI_TEMPLATE_CONTRACT_VERSION,
  status: 'ok',
  text,
});

const none = (): CliTemplateResponse => ({
  contractVersion: CLI_TEMPLATE_CONTRACT_VERSION,
  status: 'none',
});

const invalid = (error: HandoffTemplatePairError): CliTemplateResponse => ({
  contractVersion: CLI_TEMPLATE_CONTRACT_VERSION,
  status: 'invalid',
  code: error.code,
  message: error.message,
});

/** Render a pair-keyed template, mapping a pair error to the printable `invalid` result. */
function renderPair(render: () => string): CliTemplateResponse {
  try {
    return ok(render());
  } catch (error) {
    if (error instanceof HandoffTemplatePairError) return invalid(error);
    throw error;
  }
}

const renderDocument = (params: CliTemplateParams): CliTemplateResponse => {
  const template = viewDocumentTemplate(params.kind ?? '', { cli: params.cli });
  return template ? ok(template.text) : none();
};

/** One renderer per contract id. Adding an id without a renderer fails compilation. */
const CLI_TEMPLATE_RENDERERS: Record<
  CliTemplateId,
  (params: CliTemplateParams) => CliTemplateResponse
> = {
  'handoff.view-template': (params) =>
    renderPair(() =>
      viewHandoffTemplate({ ...params, nativeIntegration: params.nativeIntegration ?? true })
    ),
  'handoff.list-templates': (params) =>
    renderPair(() => listHandoffTemplatesCommand({ ...params, cli: params.cli ?? 'chatroom' })),
  'document.view-template': renderDocument,
  'plan.view-template': (params) =>
    ok(
      viewPlanTemplate({
        nativeIntegration: params.nativeIntegration ?? true,
        cli: params.cli,
      })
    ),
  'grounding.view-template': () => ok(viewGroundingTemplate()),
  'init.integration-section': () => ok(getInitSection6Template()),
  'get-next-task.guidance': () => ok(getNextTaskGuidance()),
  'get-next-task.reminder': () => ok(getNextTaskReminder()),
};

/** Resolve one CLI template by id. Every selector comes from the caller; no chatroom data is read. */
export const getCliTemplate = query({
  args: {
    id: v.union(...toLiteralValidators(CLI_TEMPLATE_IDS)),
    from: v.optional(v.string()),
    to: v.optional(v.string()),
    mode: v.optional(v.string()),
    teamId: v.optional(v.string()),
    legacyRole: v.optional(v.string()),
    legacyNextRole: v.optional(v.string()),
    kind: v.optional(v.string()),
    cli: v.optional(v.string()),
    nativeIntegration: v.optional(v.boolean()),
  },
  handler: async (_ctx, args): Promise<CliTemplateResponse> => {
    const { id, ...params } = args;
    return CLI_TEMPLATE_RENDERERS[id](params);
  },
});
