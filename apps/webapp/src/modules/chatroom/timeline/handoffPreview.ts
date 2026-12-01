import { getPlainTextPreviewText } from './plainTextPreview';

/**
 * Builds the plain-text preview shown while an agent-to-agent handoff is collapsed.
 *
 * The conversion lives in `plainTextPreview`, which the document timeline row also uses:
 * presentation-fence unwrapping, fenced-block skipping, markdown stripping, two visible
 * lines and the 240-code-point cap. Handoff output is unchanged — a heading keeps its text
 * as a preview line and headings are never omitted. The result is never parsed as markdown:
 * collapsed rows must not mount react-markdown, remark-gfm, or Shiki.
 */
export function getHandoffPreviewText(content: string): string {
  return getPlainTextPreviewText(content);
}
