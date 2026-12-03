/**
 * Static local command: print a document template. No auth, no chatroom.
 *
 * The template text lives in the backend's canonical renderer
 * (`@workspace/backend/prompts/cli/document/view-template`), which the webapp reads
 * too, so the CLI and the app can never print different skeletons or guidance. This
 * module keeps only the CLI's own concerns: the publishable-kind check, the input
 * error block and the single stdout write.
 */

import { viewDocumentTemplate } from '@workspace/backend/prompts/cli/document/view-template.js';

import { printDocumentInputError, publishableKind } from './document-inputs.js';

/** Print the template for `kind`. Returns false (after printing) for an unknown kind. */
export function printDocumentViewTemplate(
  kind: string,
  options: { cli?: string | undefined } = {}
): boolean {
  const resolved = publishableKind(kind);
  if (resolved === null) {
    printDocumentInputError({ _tag: 'InvalidDocumentKind', kind });
    return false;
  }
  console.log(viewDocumentTemplate(resolved, options).text);
  return true;
}
