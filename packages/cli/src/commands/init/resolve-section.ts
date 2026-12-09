/**
 * Resolve the `chatroom init` integration section at runtime.
 *
 * The backend owns the canonical text. The bundled renderer is the fallback,
 * and the section must keep both `<chatroom>` tags before it replaces a user
 * file section. A transport failure, a `none` response, a backend refusal, or a
 * malformed section writes the bundled text and prints one warning.
 */

import { getInitSection6Template } from '@workspace/backend/prompts/cli/init/section6-template.js';

import {
  getCliTemplateSource,
  resolveCliTemplate,
  warnBundledTemplateFallback,
  type CliTemplateBackend,
} from '../../infrastructure/templates/index.js';

/** The block must keep both tags, or a replace would corrupt the user file. */
function hasIntegrationTags(text: string): boolean {
  const open = text.indexOf('<chatroom>');
  const close = text.indexOf('</chatroom>');
  return open !== -1 && close > open;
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
  if (!hasIntegrationTags(text)) {
    warnBundledTemplateFallback(
      new Error('The backend init section is missing the <chatroom> tags.')
    );
    return bundled;
  }
  return text;
}
