export type MarkdownContentNormalizer = (input: string) => string;

/** `true` focuses at the start; `'end'` focuses with the caret after the existing text. */
export type MarkdownEditorAutoFocus = boolean | 'end';

export type MarkdownEditorProps = {
  normalizeContent?: (input: string) => string;
  /** Markdown source only; legacy HTML is normalized lossily before callbacks. */
  defaultMarkdown?: string;
  /** Called with markdown-only content changes. */
  onChange?: (markdown: string) => void;
  /** Placeholder when empty. */
  placeholder?: string;
  className?: string;
  /** Tailwind prose classes for editor typography. */
  proseClassName: string;
  /** `true` focuses at the start; `'end'` focuses with the caret after the existing text. */
  autoFocus?: MarkdownEditorAutoFocus;
  onCmdEnter?: () => void;
  initialClickCoords?: { left: number; top: number } | null;
  /** Stretch editor content to fill flex parent (modal layouts). Default false. */
  fillHeight?: boolean;
};

export type MarkdownViewerProps = {
  markdown: string;
  className?: string;
  /** Defaults to true. Pass false when an outer click-to-edit wrapper owns the body stop. */
  focusable?: boolean;
};

export type EditableMarkdownProps = {
  /** Markdown source only (controlled). */
  markdown: string;
  /** Called when user saves edited content. */
  onChange: (markdown: string) => void;
  /** Optional callback after save (receives saved markdown). */
  onSave?: (markdown: string) => void;
  /** Optional callback when user cancels editing. */
  onCancel?: () => void;
  /** Placeholder shown in empty view mode and in editor. */
  placeholder?: string;
  className?: string;
  /** Tailwind prose classes for editor mode only; view mode uses MarkdownViewer. */
  proseClassName: string;
};
