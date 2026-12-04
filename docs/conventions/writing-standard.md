# Writing standard

Apply this standard to each new or updated passage.

## Choose the rules for the text

- Use ASD-STE100 Simplified Technical English for prompts and for engineer-facing and agent-facing documents.
- Use ASD-STE100 for technical text in all handoffs and documents. This includes requirements, procedures, and verification evidence.
- Use ISO 24495-1 plain-language principles for all user-facing text. This includes labels, messages, errors, and replies.
- Use those plain-language principles for prose in all handoffs and documents. This includes summaries and overviews.
- Apply both sets of rules where their scope overlaps.

## Write technical text

- Use the active voice. Name the actor if the reader needs to know who does the work.
- Start each instruction with an action verb. Write one instruction per sentence.
- State when an option applies. State mandatory actions as instructions.
- Use full forms such as “do not.” Limit instructions to 20 words and descriptions to 25 words.
- Use approved words in their approved forms and meanings. Use established project terms for project concepts.
- Spell out abbreviations at first use. Define new terms where the reader first needs them.
- Preserve exact commands, paths, identifiers, and quotations.

Use the official writing rules, dictionary, and word-count rules when you check full conformance. [ASD-STE100 Simplified Technical English, Issue 9](https://www.asd-ste100.org/assets/files/ASD-STE100_ISSUE9.pdf)

## Write plain language

- Give the reader the information they need for their goal.
- Put the most important information first. Use headings and labels that help the reader find details.
- Use familiar words and short sentences. Explain technical terms that the reader needs.
- State the outcome and give the reader a clear next action when action is necessary.

[ISO 24495-1:2023 plain-language principles](https://www.iso.org/standard/78907.html)

## Use project terms consistently

- A **session** is one period of agent operation. It can span several chatroom tasks.
- A **chatroom task** is one unit of work. Use `chatroom-task` when you refer to the named prompt glossary entry.
- A **handoff** delivers work to another role or the user and completes the current chatroom task.

## Maintain the standard

The prompt engineer checks the writing rules on each prompt change it designs. Record the shared rule that each affected role receives. Give the exact wording for any gap and a check for the new behavior. Implementers run the repository writing check and review the rendered text. Convert legacy text when you change it. Remove the corresponding baseline entries after conversion.

From the repository root, run `bun scripts/check-writing-standard.ts`.

The checker skips backtick and tilde fences at the top level, in blockquotes, and on list marker lines. It skips pipe-delimited tables with matching header and delimiter counts. One-column tables can have rows without pipes. The checker skips inline code, bare URLs, and inline link destinations with balanced parentheses and optional titles. It reads link labels. Other Markdown forms can produce inaccurate findings. Use the checker as an aid. Review vocabulary, meaning, and plain language.
