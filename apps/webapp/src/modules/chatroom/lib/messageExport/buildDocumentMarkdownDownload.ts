export interface DocumentDownloadSource {
  documentId: string;
  version: number;
  kind?: string | undefined;
  content: string;
  /** The displayed version's timestamp. */
  createdAt: number;
}

/**
 * Exports the displayed version of a document with the citation in front matter, so the
 * file states which `id@version` it reproduces. The body is the stored Markdown unchanged.
 */
export function buildDocumentMarkdownDownload(source: DocumentDownloadSource): string {
  const frontmatter =
    `---\ndocument: ${source.documentId}@${source.version}\n` +
    `kind: ${source.kind ?? 'document'}\n` +
    `date: ${new Date(source.createdAt).toISOString()}\n---\n\n`;
  return frontmatter + source.content;
}
