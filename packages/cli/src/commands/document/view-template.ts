/**
 * Command: print a document template. No auth, no chatroom.
 *
 * The backend renders the latest template. The bundled canonical renderer
 * (`@workspace/backend/prompts/cli/document/view-template`), which the webapp
 * reads too, is the offline fallback. This module keeps the CLI's own concerns:
 * the publishable-kind check, the input error block, and the single stdout
 * write.
 */

import { viewDocumentTemplate } from '@workspace/backend/prompts/cli/document/view-template.js';
import type { DocumentKind } from '@workspace/backend/src/domain/entities/document.js';

import { printDocumentInputError, publishableKind } from './document-inputs.js';
import {
  CliTemplateInvalidError,
  createConvexTemplateBackend,
  getCliTemplateSource,
  resolveCliTemplate,
  warnBundledTemplateFallback,
  type CliTemplateBackend,
} from '../../infrastructure/templates/index.js';

export interface DocumentViewTemplateOptions {
  /** CLI invocation embedded in the template commands (default `chatroom`). */
  cli?: string | undefined;
  /** Test seam; production uses the Convex adapter. */
  backend?: CliTemplateBackend | undefined;
}

function printInvalidKind(kind: string): false {
  printDocumentInputError({ _tag: 'InvalidDocumentKind', kind });
  return false;
}

async function resolveDocumentText(
  kind: DocumentKind,
  options: DocumentViewTemplateOptions
): Promise<string | null> {
  const { text } = await resolveCliTemplate(
    { id: 'document.view-template', kind, cli: options.cli },
    {
      backend: options.backend ?? createConvexTemplateBackend(),
      bundled: () => viewDocumentTemplate(kind, { cli: options.cli })?.text ?? null,
      source: getCliTemplateSource(),
      onFallback: warnBundledTemplateFallback,
    }
  );
  return text;
}

function printFailure(error: unknown, kind: string): false {
  if (error instanceof CliTemplateInvalidError) console.error(`❌ ${error.message}`);
  else printDocumentInputError({ _tag: 'InvalidDocumentKind', kind });
  return false;
}

/** Print the template for `kind`. Returns false (after printing) for an unknown kind. */
export async function printDocumentViewTemplate(
  kind: string,
  options: DocumentViewTemplateOptions = {}
): Promise<boolean> {
  const resolved = publishableKind(kind);
  if (resolved === null) return printInvalidKind(kind);
  try {
    const text = await resolveDocumentText(resolved, options);
    if (text === null) return printInvalidKind(kind);
    console.log(text);
    return true;
  } catch (error) {
    return printFailure(error, kind);
  }
}
