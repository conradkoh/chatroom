---
type: guide
title: codesketch
description: What a codesketch is and how to write the term in human-facing text.
tags: [product, codesketch, attachments]
status: stable
---

# codesketch

A codesketch is a small, named set of text files that a user drafts in Chatroom and attaches to a message. A sent message carries an immutable copy of the files, and later edits to the draft do not change the sent copy.

## How to write the term

Write `codesketch` as one lowercase word in human-facing text. Write the plural as `codesketches`. Use the lowercase form in headings and at the start of a sentence. Use it in interface labels, error messages, documentation, and comments. Do not use a capitalised form, a two-word form, or an all-caps form in human-facing text. Do not call a codesketch a sketch in human-facing text, because `Sketch` names a separate drawing attachment.

## Code identifiers

Code keeps its programming conventions. Do not rename these names for the term rule:

- Component and file names such as `CodeSketchEditor`
- Fields such as `attachedCodesketches`
- Constants such as `CODESKETCH_MAX_NAME_LENGTH`
- The standalone `Sketch` attachment type

Other code identifiers also keep their existing forms.
