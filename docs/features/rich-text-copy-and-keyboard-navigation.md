# Read-only rich text copy, selection, and keyboard navigation

Feature: Read-only rich text copy, selection, and keyboard navigation

This feature gives every reader one consistent model for copying a complete link,
selecting text, and moving keyboard focus through read-only rich text. Every
scenario below maps to an automated test through the traceability table at the
end of this document.

## Terms

- **link target**: The complete value that a link opens. For an external anchor
  it is the absolute destination URL. For a workspace file link it is the
  normalized workspace path with its line range when present, without the
  `workspace:` prefix. For an inline-code workspace path it is the full
  displayed path text, including any `:line` or `#L` suffix.
- **link block**: The whole link element, including every visible character of
  its label or path.
- **selection gesture**: A primary-button pointer drag that moves past the
  drag-selection threshold and ends with a non-collapsed text selection.
- **edit mode**: The state where a click-to-edit surface replaces its read-only
  body with a rich-text editor and shows Save and Cancel.
- **rich-text body**: The read-only markdown container that holds text and links
  for one message, document, preview, or detail modal body. It carries one
  accessible role, one exact accessible name, and one focus stop in tab order.

## R1 — Define the in-scope read-only rich-text surfaces and link kinds

Scenario: R1-S1 Shared markdown maps render an external anchor as a read-only link
Given a read-only rich-text body rendered by a shared markdown component map
When the body contains an external anchor with an href
Then the anchor opens in a new tab with `rel="noopener noreferrer"` and uses the shared link behaviour

Scenario: R1-S2 A workspace href renders a workspace link button
Given a read-only rich-text body rendered by a shared markdown component map
When the body contains a markdown link with a workspace href
Then the link renders as a workspace link button that activates the parsed workspace file location on a plain click

Scenario: R1-S3 An inline-code workspace path renders a workspace link button
Given a read-only rich-text body whose inline code matches a workspace path
When react-markdown renders the inline code
Then the path renders as a workspace link button and keeps its full displayed path as its link target

Scenario: R1-S4 Compact button-trigger previews keep plain non-interactive markdown
Given a compact preview rendered inside a button trigger
When the preview content contains markdown links or workspace paths
Then the preview renders plain text with no link target and the trigger keeps its own keyboard behaviour

## R2 — Right-click Copy on a link copies the whole link target

Scenario: R2-S1 Right-clicking an external anchor copies the complete destination URL
Given a read-only rich-text body with an external anchor
When the reader right-clicks the anchor and chooses Copy
Then the clipboard contains the complete destination URL, including scheme, host, path, query, and fragment

Scenario: R2-S2 Right-clicking a workspace link copies the normalized path with its line range
Given a read-only rich-text body with a workspace file link
When the reader right-clicks the link and chooses Copy
Then the clipboard contains the normalized workspace path with its line range and no `workspace:` prefix

Scenario: R2-S3 Right-clicking an inline-code workspace path copies the full displayed path
Given a read-only rich-text body with an inline-code workspace path
When the reader right-clicks the path and chooses Copy
Then the clipboard contains the full displayed path text, including any `:line` or `#L` suffix

Scenario: R2-S4 Right-clicking an unresolvable workspace link copies the visible link text
Given a read-only rich-text body with a workspace link whose target cannot be resolved
When the reader right-clicks the link and chooses Copy
Then the clipboard contains the full visible link text and activation behaviour stays unchanged

Scenario: R2-S5 Right-clicking a link does not open a tab, open a file, or change the view
Given a read-only rich-text body with a link
When the reader right-clicks the link
Then the anchor does not open a tab, the workspace link does not open a file, and the current view does not change

## R3 — Right-click selects the whole link block before the Copy action

Scenario: R3-S1 Right-clicking a link with a collapsed selection selects every visible character of the link block
Given a read-only rich-text body with a link and a collapsed selection
When the reader right-clicks the link
Then the browser selection covers every visible character of the link block before the context menu opens

Scenario: R3-S2 Right-clicking a link whose label differs from its destination copies the destination target
Given a read-only rich-text body with a link whose visible label differs from its destination
When the reader right-clicks the link and chooses Copy
Then the selection covers the whole link element and the clipboard contains the full destination link target

Scenario: R3-S3 The native browser context menu is kept on right-click
Given a read-only rich-text body with a link
When the reader right-clicks the link
Then the native browser context menu opens and the app does not suppress it

Scenario: R3-S4 Cmd/Ctrl+C immediately after right-click copies the same complete target
Given a read-only rich-text body with a link
When the reader right-clicks the link and then presses Cmd+C or Ctrl+C
Then the clipboard contains the same complete link target

## R4 — Right-click outside a link and cross-boundary selections keep the user's selection

Scenario: R4-S1 Right-clicking plain text outside a link keeps the selection unchanged
Given a read-only rich-text body with a text selection on plain text outside a link
When the reader right-clicks that plain text
Then the selection stays unchanged and Copy copies the exact selected text

Scenario: R4-S2 Right-clicking a link with a cross-boundary selection keeps that exact selection
Given a read-only rich-text body with a non-collapsed selection that contains text outside the right-clicked link
When the reader right-clicks the link
Then the selection stays unchanged and Copy copies the exact selected text, including text inside and outside the link

Scenario: R4-S3 Right-clicking a link with a selection wholly inside it expands to the whole link block
Given a read-only rich-text body with a non-collapsed selection wholly inside the right-clicked link
When the reader right-clicks the link
Then the selection expands to the whole link block and Copy yields the complete link target

Scenario: R4-S4 Right-clicking blank space between blocks keeps the selection unchanged
Given a read-only rich-text body with a text selection and blank space between blocks
When the reader right-clicks the blank space
Then the selection stays unchanged

## R5 — Ordinary text selection and selected-text copy stay verbatim

Scenario: R5-S1 Drag-selection that starts or ends inside a link covers the exact dragged text
Given a read-only rich-text body with a link
When the reader drags a selection that starts or ends inside the link
Then the selection covers exactly the dragged text with no expansion to the whole link block

Scenario: R5-S2 Cmd/Ctrl+C with a non-collapsed selection copies the exact selected text
Given a read-only rich-text body with a non-collapsed text selection
When the reader presses Cmd+C or Ctrl+C
Then the clipboard contains exactly the selected text with no expansion to the link target

Scenario: R5-S3 Context menu Copy with a non-collapsed selection copies the exact selected text
Given a read-only rich-text body with a non-collapsed text selection inside a link
When the reader chooses Copy from the native context menu
Then the copy writes exactly the selected text with no expansion to the link target

Scenario: R5-S4 Double-click word selection and triple-click block selection keep native selection
Given a read-only rich-text body with text and a link
When the reader double-clicks a word or triple-clicks a block
Then the native word or block selection stays intact and copies verbatim

## R6 — Selection gestures do not activate links or enter edit mode

Scenario: R6-S1 A plain primary click on a link keeps its existing activation
Given a read-only rich-text body with an external anchor and a workspace link
When the reader performs a plain primary click on the link
Then the external anchor opens a new tab and the workspace link calls onOpenFile with its parsed location

Scenario: R6-S2 A drag-selection gesture that releases over a link does not activate the link
Given a read-only rich-text body with a link
When the reader performs a selection gesture that releases the pointer over the link
Then the link does not open a tab, open a file, or change the view

Scenario: R6-S3 A non-primary pointer button never activates a workspace link button
Given a read-only rich-text body with a workspace link button
When the reader presses a non-primary pointer button on the button
Then the workspace link button does not call onOpenFile

Scenario: R6-S4 A plain click on non-interactive content inside a click-to-edit wrapper enters edit mode
Given a click-to-edit wrapper in view mode with a collapsed selection
When the reader performs a plain click on non-interactive body content
Then the surface enters edit mode and shows Save and Cancel

Scenario: R6-S5 Clicking a link or interactive control inside a click-to-edit wrapper does not enter edit mode
Given a click-to-edit wrapper whose body contains a link or another interactive control
When the reader clicks that interactive control
Then the surface does not enter edit mode

Scenario: R6-S6 A selection gesture or non-collapsed selection inside a click-to-edit wrapper does not enter edit mode and keeps the selection
Given a click-to-edit wrapper with a selection gesture or a non-collapsed selection inside it
When the gesture ends with a click inside the wrapper
Then the surface does not enter edit mode and the selection stays intact

Scenario: R6-S7 Right-click inside a click-to-edit wrapper does not enter edit mode
Given a click-to-edit wrapper in view mode
When the reader right-clicks inside the wrapper
Then the surface does not enter edit mode

Scenario: R6-S8 Enter or Space on the focused wrapper enters edit mode
Given a click-to-edit wrapper with focus on the wrapper itself
When the reader presses Enter or Space
Then the surface enters edit mode

Scenario: R6-S9 Enter or Space on a focused nested link activates the link and does not enter edit mode
Given a click-to-edit wrapper with focus on a nested link
When the reader presses Enter or Space
Then the nested link activates and the surface does not enter edit mode

Scenario: R6-S10 Tab moves focus from the wrapper to its links without entering edit mode
Given a click-to-edit wrapper with focus on the wrapper itself
When the reader presses Tab
Then focus moves to the wrapper's first link and the surface does not enter edit mode

Scenario: R6-S11 Keyboard activation of a link after a plain-text drag selection in the same block activates the link
Given a read-only rich-text body with a link and a plain-text drag selection in the same block
When the reader focuses the link and presses Enter or Space
Then the link activates and no edit mode opens

## R7 — Read-only rich-text bodies and links are keyboard focusable

Scenario: R7-S1 Each read-only rich-text body is one focus stop with an accessible role and exact name
Given an in-scope read-only rich-text body
When the body renders its content
Then it is one focus stop in document tab order with a non-empty role and the exact accessible name for its surface

Scenario: R7-S2 Tab and Shift+Tab move focus through bodies and links in DOM order
Given a read-only rich-text body with links and surrounding focusable controls
When the reader presses Tab and Shift+Tab
Then focus moves through the body stop and each link in DOM order

Scenario: R7-S3 A focused body shows the inset or outer 2px accent focus ring
Given a focusable read-only rich-text body
When the body receives focus
Then it shows a visible 2px `--chatroom-accent` focus boundary that uses the inset style for padded bodies and the outer style otherwise

Scenario: R7-S4 A focused link shows the 2px outer accent ring and an underline
Given a focusable link inside a read-only rich-text body
When the link receives keyboard focus
Then it shows a visible 2px outer `--chatroom-accent` ring and a solid underline

Scenario: R7-S5 Nested bodies add no second focus stop inside an outer region
Given an outer focusable body region containing a nested body region
When the surface renders
Then only the outer region is a body focus stop and the nested body adds no second stop

Scenario: R7-S6 Compact previews inside button triggers add no nested body focus stop
Given a compact markdown preview rendered inside a button trigger
When the preview renders
Then it adds no nested body focus stop and the trigger keeps its own keyboard behaviour

Scenario: R7-S7 Empty or loading bodies expose no body focus stop
Given a surface with empty content or a loading state
When the surface renders
Then it exposes no body focus stop and no link focus stop

Scenario: R7-S8 An open modal focus trap keeps Tab inside the modal
Given an open modal dialog with focusable rich-text content
When the reader presses Tab repeatedly
Then focus stays inside the modal focus trap

Scenario: R7-S9 The MarkdownViewer region and the EditableMarkdown wrapper expose their exact roles and names
Given the MarkdownViewer component and the EditableMarkdown wrapper
When they render read-only content
Then MarkdownViewer renders a `region` named `Markdown content` and EditableMarkdown renders a `button` named `Edit markdown` with no nested `Markdown content` region

## R8 — Keyboard copy reaches the focused link target and the focused body text

Scenario: R8-S1 Cmd/Ctrl+C on a focused link with a collapsed selection copies the complete link target
Given a focused link inside a read-only rich-text body with a collapsed selection
When the reader presses Cmd+C or Ctrl+C
Then the clipboard contains the complete link target and the shortcut does not activate the link

Scenario: R8-S2 Cmd/Ctrl+C with a non-collapsed selection copies the exact selected text, not the link target
Given a focused link inside a read-only rich-text body with a non-collapsed selection
When the reader presses Cmd+C or Ctrl+C
Then the clipboard copy keeps the exact selected text and the link target does not override it

Scenario: R8-S3 Cmd/Ctrl+A on a focused body selects all text of that body only
Given a read-only rich-text body with focus on the body itself and a collapsed selection
When the reader presses Cmd+A or Ctrl+A
Then the selection covers all text of that body only and not the surrounding page

Scenario: R8-S4 Cmd/Ctrl+C and Cmd/Ctrl+A keep native behaviour in an editable target
Given an editable target such as an input, a textarea, a select, contenteditable, or a rich-text editor
When the reader presses Cmd+C or Cmd+A, or Ctrl+C or Ctrl+A
Then the editable target keeps its native copy and select-all behaviour

Scenario: R8-S5 A failed keyboard link copy leaves the clipboard unchanged and shows no feedback
Given a focused link inside a read-only rich-text body and a clipboard write that fails
When the reader presses Cmd+C or Ctrl+C
Then the clipboard stays unchanged, no link opens, no uncaught error occurs, and no toast, snackbar, or pop-up appears

Scenario: R8-S6 Existing shortcuts and arrow or typing keys are not intercepted in a read-only body
Given focus inside a read-only rich-text body
When the reader presses arrow keys, typing keys, Cmd/Ctrl+Enter, Cmd/Ctrl+W, Cmd/Ctrl+Shift+F, Cmd/Ctrl+I, Cmd/Ctrl+S, Escape, or Tab
Then the existing shortcut or native key behaviour continues unchanged

## R9 — Publish the BDD behaviour list and trace every scenario to tests

Scenario: R9-S1 The behaviour document defines the five terms and groups scenarios by requirement id
Given the committed behaviour document at `docs/features/rich-text-copy-and-keyboard-navigation.md`
When the document is read
Then it defines the five terms, uses Gherkin steps, groups every scenario by requirement id, and lists no implementation detail in the scenario steps

Scenario: R9-S2 Every scenario id traces to a test file in the traceability table
Given the traceability table in the behaviour document
When the table is read
Then every scenario id maps to at least one existing test file that contains that scenario id

Scenario: R9-S3 Every scenario id appears in an automated test title
Given every scenario id and title in the behaviour document
When the repository test files are searched
Then at least one automated test title contains the scenario id and its title

Scenario: R9-S4 The downstream Playwright spec covers real-browser focus, selection, and copy with the downstream tag
Given the Playwright spec `apps/webapp/tests/e2e/specs/downstream/rich-text-focus-and-copy.spec.ts`
When the spec is read
Then it imports and applies the downstream tag and covers focus visibility, tab order, focus trap, native selection, selection gestures, and clipboard content

## R10 — Keep existing markdown rendering and navigation behaviour

Scenario: R10-S1 Long workspace paths keep the overflow-wrap anywhere contract
Given the shared workspace file link button class list
When the class list is inspected
Then it contains `[overflow-wrap:anywhere]` and `select-text` and never contains `break-words`

Scenario: R10-S2 Workspace link activation still calls onOpenFile with the parsed location
Given a workspace link inside a read-only rich-text body
When the reader performs a plain primary click on it
Then onOpenFile receives the parsed workspace file location

Scenario: R10-S3 External anchors keep the new-tab attributes
Given a read-only rich-text body with an external anchor
When the anchor renders
Then it keeps `target="_blank"` and `rel="noopener noreferrer"`

Scenario: R10-S4 Plain-text review markdown keeps links and inline code non-clickable
Given the plain-text review markdown component map
When content with markdown links and inline-code paths renders
Then no link or workspace link button is rendered and the inline code stays plain code

Scenario: R10-S5 The fenced code Copy button still copies the whole code block
Given a fenced code block rendered by a shared markdown component map
When the reader activates the Copy button
Then the clipboard receives the whole code block text

Scenario: R10-S6 Empty paragraph spacers still render
Given markdown with an empty paragraph spacer
When the markdown renders
Then the existing empty paragraph spacer element keeps rendering

## Traceability

| Scenario | Title                                                                                                                          | Test file(s)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1-S1    | Shared markdown maps render an external anchor as a read-only link                                                             | `apps/webapp/src/modules/chatroom/components/markdown-utils.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| R1-S2    | A workspace href renders a workspace link button                                                                               | `apps/webapp/src/modules/chatroom/components/markdown-utils.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| R1-S3    | An inline-code workspace path renders a workspace link button                                                                  | `apps/webapp/src/modules/chatroom/components/markdown-utils.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| R1-S4    | Compact button-trigger previews keep plain non-interactive markdown                                                            | `apps/webapp/src/modules/chatroom/components/timeline/TimelineContextMessage.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                             |
| R2-S1    | Right-clicking an external anchor copies the complete destination URL                                                          | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`, `apps/webapp/tests/e2e/specs/downstream/rich-text-focus-and-copy.spec.ts`                                                                                                                                                                                                                                                                                                                                                                 |
| R2-S2    | Right-clicking a workspace link copies the normalized path with its line range                                                 | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R2-S3    | Right-clicking an inline-code workspace path copies the full displayed path                                                    | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R2-S4    | Right-clicking an unresolvable workspace link copies the visible link text                                                     | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R2-S5    | Right-clicking a link does not open a tab, open a file, or change the view                                                     | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R3-S1    | Right-clicking a link with a collapsed selection selects every visible character of the link block                             | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`, `apps/webapp/tests/e2e/specs/downstream/rich-text-focus-and-copy.spec.ts`                                                                                                                                                                                                                                                                                                                                                                 |
| R3-S2    | Right-clicking a link whose label differs from its destination copies the destination target                                   | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R3-S3    | The native browser context menu is kept on right-click                                                                         | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R3-S4    | Cmd/Ctrl+C immediately after right-click copies the same complete target                                                       | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R4-S1    | Right-clicking plain text outside a link keeps the selection unchanged                                                         | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R4-S2    | Right-clicking a link with a cross-boundary selection keeps that exact selection                                               | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`, `apps/webapp/tests/e2e/specs/downstream/rich-text-focus-and-copy.spec.ts`                                                                                                                                                                                                                                                                                                                                                                 |
| R4-S3    | Right-clicking a link with a selection wholly inside it expands to the whole link block                                        | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R4-S4    | Right-clicking blank space between blocks keeps the selection unchanged                                                        | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R5-S1    | Drag-selection that starts or ends inside a link covers the exact dragged text                                                 | `apps/webapp/tests/e2e/specs/downstream/rich-text-focus-and-copy.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| R5-S2    | Cmd/Ctrl+C with a non-collapsed selection copies the exact selected text                                                       | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`, `apps/webapp/tests/e2e/specs/downstream/rich-text-focus-and-copy.spec.ts`                                                                                                                                                                                                                                                                                                                                                                 |
| R5-S3    | Context menu Copy with a non-collapsed selection copies the exact selected text                                                | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R5-S4    | Double-click word selection and triple-click block selection keep native selection                                             | `apps/webapp/tests/e2e/specs/downstream/rich-text-focus-and-copy.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| R6-S1    | A plain primary click on a link keeps its existing activation                                                                  | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R6-S2    | A drag-selection gesture that releases over a link does not activate the link                                                  | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`, `apps/webapp/tests/e2e/specs/downstream/rich-text-focus-and-copy.spec.ts`                                                                                                                                                                                                                                                                                                                                                                 |
| R6-S3    | A non-primary pointer button never activates a workspace link button                                                           | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R6-S4    | A plain click on non-interactive content inside a click-to-edit wrapper enters edit mode                                       | `apps/webapp/src/modules/chatroom/components/TaskDetailModal.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| R6-S5    | Clicking a link or interactive control inside a click-to-edit wrapper does not enter edit mode                                 | `apps/webapp/src/modules/chatroom/attachments/shared/AttachmentMarkdownModal.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                             |
| R6-S6    | A selection gesture or non-collapsed selection inside a click-to-edit wrapper does not enter edit mode and keeps the selection | `apps/webapp/src/modules/chatroom/components/TaskDetailModal.test.tsx`, `apps/webapp/src/components/markdown-editor/components/EditableMarkdown.test.tsx`, `apps/webapp/src/modules/chatroom/attachments/shared/AttachmentMarkdownModal.test.tsx`                                                                                                                                                                                                                                                                  |
| R6-S7    | Right-click inside a click-to-edit wrapper does not enter edit mode                                                            | `apps/webapp/src/modules/chatroom/attachments/shared/AttachmentMarkdownModal.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                             |
| R6-S8    | Enter or Space on the focused wrapper enters edit mode                                                                         | `apps/webapp/src/modules/chatroom/components/TaskDetailModal.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| R6-S9    | Enter or Space on a focused nested link activates the link and does not enter edit mode                                        | `apps/webapp/src/components/markdown-editor/components/EditableMarkdown.test.tsx`, `apps/webapp/src/modules/chatroom/attachments/shared/AttachmentMarkdownModal.test.tsx`, `apps/webapp/tests/e2e/specs/downstream/rich-text-focus-and-copy.spec.ts`                                                                                                                                                                                                                                                               |
| R6-S10   | Tab moves focus from the wrapper to its links without entering edit mode                                                       | `apps/webapp/src/modules/chatroom/attachments/shared/AttachmentMarkdownModal.test.tsx`, `apps/webapp/tests/e2e/specs/downstream/rich-text-focus-and-copy.spec.ts`                                                                                                                                                                                                                                                                                                                                                  |
| R6-S11   | Keyboard activation of a link after a plain-text drag selection in the same block activates the link                           | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`, `apps/webapp/src/modules/chatroom/components/markdown-utils.test.tsx`                                                                                                                                                                                                                                                                                                                                                                     |
| R7-S1    | Each read-only rich-text body is one focus stop with an accessible role and exact name                                         | `apps/webapp/src/components/markdown-editor/components/RichTextBodyRegion.test.tsx`, `apps/webapp/src/modules/chatroom/components/timeline/TimelineUserMessage.test.tsx`, `apps/webapp/src/modules/chatroom/components/TaskDetailModal.test.tsx`, `apps/webapp/src/modules/chatroom/components/BacklogItemDetailModal.test.tsx`, `apps/webapp/src/modules/chatroom/components/WorkQueue/QueuedMessageDetailModal.test.tsx`, `apps/webapp/src/modules/chatroom/attachments/shared/AttachmentMarkdownModal.test.tsx` |
| R7-S2    | Tab and Shift+Tab move focus through bodies and links in DOM order                                                             | `apps/webapp/src/components/markdown-editor/components/RichTextBodyRegion.test.tsx`, `apps/webapp/tests/e2e/specs/downstream/rich-text-focus-and-copy.spec.ts`                                                                                                                                                                                                                                                                                                                                                     |
| R7-S3    | A focused body shows the inset or outer 2px accent focus ring                                                                  | `apps/webapp/src/components/markdown-editor/components/RichTextBodyRegion.test.tsx`, `apps/webapp/tests/e2e/specs/downstream/rich-text-focus-and-copy.spec.ts`                                                                                                                                                                                                                                                                                                                                                     |
| R7-S4    | A focused link shows the 2px outer accent ring and an underline                                                                | `apps/webapp/src/modules/chatroom/components/markdown-utils.test.tsx`, `apps/webapp/src/components/markdown-editor/components/MarkdownViewer.test.tsx`, `apps/webapp/tests/e2e/specs/downstream/rich-text-focus-and-copy.spec.ts`                                                                                                                                                                                                                                                                                  |
| R7-S5    | Nested bodies add no second focus stop inside an outer region                                                                  | `apps/webapp/src/components/markdown-editor/components/RichTextBodyRegion.test.tsx`, `apps/webapp/src/modules/chatroom/components/timeline/TimelineHandoffDetailsDialog.test.tsx`                                                                                                                                                                                                                                                                                                                                  |
| R7-S6    | Compact previews inside button triggers add no nested body focus stop                                                          | `apps/webapp/src/modules/chatroom/components/timeline/TimelineContextMessage.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                             |
| R7-S7    | Empty or loading bodies expose no body focus stop                                                                              | `apps/webapp/src/modules/chatroom/components/timeline/TimelineUserMessage.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                |
| R7-S8    | An open modal focus trap keeps Tab inside the modal                                                                            | `apps/webapp/tests/e2e/specs/downstream/rich-text-focus-and-copy.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| R7-S9    | The MarkdownViewer region and the EditableMarkdown wrapper expose their exact roles and names                                  | `apps/webapp/src/components/markdown-editor/components/MarkdownViewer.test.tsx`, `apps/webapp/src/components/markdown-editor/components/EditableMarkdown.test.tsx`                                                                                                                                                                                                                                                                                                                                                 |
| R8-S1    | Cmd/Ctrl+C on a focused link with a collapsed selection copies the complete link target                                        | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`, `apps/webapp/tests/e2e/specs/downstream/rich-text-focus-and-copy.spec.ts`                                                                                                                                                                                                                                                                                                                                                                 |
| R8-S2    | Cmd/Ctrl+C with a non-collapsed selection copies the exact selected text, not the link target                                  | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R8-S3    | Cmd/Ctrl+A on a focused body selects all text of that body only                                                                | `apps/webapp/src/components/markdown-editor/components/RichTextBodyRegion.test.tsx`, `apps/webapp/tests/e2e/specs/downstream/rich-text-focus-and-copy.spec.ts`                                                                                                                                                                                                                                                                                                                                                     |
| R8-S4    | Cmd/Ctrl+C and Cmd/Ctrl+A keep native behaviour in an editable target                                                          | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R8-S5    | A failed keyboard link copy leaves the clipboard unchanged and shows no feedback                                               | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R8-S6    | Existing shortcuts and arrow or typing keys are not intercepted in a read-only body                                            | `apps/webapp/src/modules/chatroom/components/readOnlyRichText.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R9-S1    | The behaviour document defines the five terms and groups scenarios by requirement id                                           | `apps/webapp/src/modules/chatroom/richTextCopyBdd.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| R9-S2    | Every scenario id traces to a test file in the traceability table                                                              | `apps/webapp/src/modules/chatroom/richTextCopyBdd.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| R9-S3    | Every scenario id appears in an automated test title                                                                           | `apps/webapp/src/modules/chatroom/richTextCopyBdd.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| R9-S4    | The downstream Playwright spec covers real-browser focus, selection, and copy with the downstream tag                          | `apps/webapp/src/modules/chatroom/richTextCopyBdd.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| R10-S1   | Long workspace paths keep the overflow-wrap anywhere contract                                                                  | `apps/webapp/src/modules/chatroom/components/markdown-utils.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| R10-S2   | Workspace link activation still calls onOpenFile with the parsed location                                                      | `apps/webapp/src/modules/chatroom/components/markdown-utils.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| R10-S3   | External anchors keep the new-tab attributes                                                                                   | `apps/webapp/src/modules/chatroom/components/markdown-utils.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| R10-S4   | Plain-text review markdown keeps links and inline code non-clickable                                                           | `apps/webapp/src/modules/chatroom/components/markdown-utils.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| R10-S5   | The fenced code Copy button still copies the whole code block                                                                  | `apps/webapp/src/modules/chatroom/components/markdown-utils.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| R10-S6   | Empty paragraph spacers still render                                                                                           | `apps/webapp/src/modules/chatroom/components/markdown-utils.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                              |
