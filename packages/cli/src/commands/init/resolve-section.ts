/**
 * Resolve the `chatroom init` integration section at runtime.
 *
 * The backend owns the canonical text. The bundled renderer is the fallback,
 * and the section must hold exactly one `<chatroom>` tag pair before it
 * replaces a user file section. A transport failure, a `none` response, a
 * backend refusal, or a malformed section writes the bundled text and prints
 * one warning.
 */

import { getInitSection6Template } from '@workspace/backend/prompts/cli/init/section6-template.js';

import {
  getCliTemplateSource,
  resolveCliTemplate,
  warnBundledTemplateFallback,
  type CliTemplateBackend,
} from '../../infrastructure/templates/index.js';

const OPEN_TAG = '<chatroom>';
const CLOSE_TAG = '</chatroom>';

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/**
 * The block must hold exactly one ordered tag pair, or a replace would corrupt
 * the user file: `replaceIntegrationSection` cuts from the first open tag to
 * the first close tag and drops everything after it.
 */
function integrationTagProblem(text: string): string | null {
  const open = countOccurrences(text, OPEN_TAG);
  const close = countOccurrences(text, CLOSE_TAG);
  const ordered = open === 1 && close === 1 && text.indexOf(OPEN_TAG) < text.indexOf(CLOSE_TAG);
  if (ordered) return null;
  return `The backend init section must hold exactly one ${OPEN_TAG} tag before one ${CLOSE_TAG} tag (found ${open} and ${close}).`;
}

/** Resolve the section text, validating the tags and falling back with one warning. */
export async function resolveInitSectionText(backend: CliTemplateBackend): Promise<string> {
  const bundled = getInitSection6Template();

  let text: string | null;
  try {
    ({ text } = await resolveCliTemplate(
      { id: 'init.integration-section' },
      {
        backend,
        bundled: () => bundled,
        source: getCliTemplateSource(),
        onFallback: warnBundledTemplateFallback,
      }
    ));
  } catch (error) {
    // A backend refusal is not a user error here: init must still write a section.
    warnBundledTemplateFallback(error);
    return bundled;
  }

  if (text === null) {
    warnBundledTemplateFallback(new Error('The backend returned no init section.'));
    return bundled;
  }
  const problem = integrationTagProblem(text);
  if (problem !== null) {
    warnBundledTemplateFallback(new Error(problem));
    return bundled;
  }
  return text;
}
