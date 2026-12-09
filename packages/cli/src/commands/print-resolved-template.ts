/**
 * Shared command printer for templates resolved at runtime.
 *
 * The handoff, plan, and grounding commands share one output contract: print
 * the resolved text, or print the renderer's message and exit 1. This helper
 * owns that responsibility; each command owns only its request and bundled
 * renderer.
 */

import type { CliTemplateRequest } from '@workspace/backend/prompts/cli/templates/contract.js';

import {
  createConvexTemplateBackend,
  getCliTemplateSource,
  resolveCliTemplate,
  warnBundledTemplateFallback,
  type CliTemplateBackend,
} from '../infrastructure/templates/index.js';

export interface PrintResolvedTemplateOptions {
  request: CliTemplateRequest;
  /** The offline renderer; its thrown messages stay exact. */
  bundled: () => string;
  /** Used when a successful response has no text. */
  missingMessage: string;
  /** Test seam; production uses the Convex adapter. */
  backend?: CliTemplateBackend | undefined;
}

function printFailure(error: unknown): never {
  console.error(`❌ ${error instanceof Error ? error.message : String(error)}`);
  return process.exit(1);
}

async function resolveText(options: PrintResolvedTemplateOptions): Promise<string> {
  const { text } = await resolveCliTemplate(options.request, {
    backend: options.backend ?? createConvexTemplateBackend(),
    bundled: options.bundled,
    source: getCliTemplateSource(),
    onFallback: warnBundledTemplateFallback,
  });
  if (text === null) throw new Error(options.missingMessage);
  return text;
}

export async function printResolvedTemplate(options: PrintResolvedTemplateOptions): Promise<void> {
  try {
    console.log(await resolveText(options));
  } catch (error) {
    printFailure(error);
  }
}
