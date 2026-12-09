/**
 * Wire contract for CLI templates resolved at runtime.
 *
 * The CLI sends selectors only. The backend performs every substitution and
 * returns final text. A breaking change to an existing id's parameter meaning
 * requires a new id; the backend keeps the old id until the minimum supported
 * CLI version passes.
 *
 * Constraints:
 * - Pure module: no Convex runtime imports, no console, no DB, no ambient env.
 */

/** Version of the request/response shape; the CLI ignores it today. */
export const CLI_TEMPLATE_CONTRACT_VERSION = 1 as const;

/** Prompt text a CLI may request by id. */
export const CLI_TEMPLATE_IDS = [
  'handoff.view-template',
  'handoff.list-templates',
  'document.view-template',
  'plan.view-template',
  'grounding.view-template',
  'init.integration-section',
  'get-next-task.guidance',
  'get-next-task.reminder',
] as const;

export type CliTemplateId = (typeof CLI_TEMPLATE_IDS)[number];

/** Selectors for one template render. It carries no chatroom context or user data. */
export interface CliTemplateRequest {
  id: CliTemplateId;
  from?: string | undefined;
  to?: string | undefined;
  mode?: string | undefined;
  teamId?: string | undefined;
  legacyRole?: string | undefined;
  legacyNextRole?: string | undefined;
  kind?: string | undefined;
  cli?: string | undefined;
  nativeIntegration?: boolean | undefined;
}

export type CliTemplateResponse =
  | { contractVersion: typeof CLI_TEMPLATE_CONTRACT_VERSION; status: 'ok'; text: string }
  | { contractVersion: typeof CLI_TEMPLATE_CONTRACT_VERSION; status: 'none' }
  | {
      contractVersion: typeof CLI_TEMPLATE_CONTRACT_VERSION;
      status: 'invalid';
      code: string;
      message: string;
    };
