/**
 * Writing standard section.
 *
 * One shared rule for agent-facing prompts, documents, handoffs, and user-facing text.
 * Every render path that delivers role guidance embeds this exact text once.
 * Keep the rule within 160 words.
 */

/** Shared writing rule injected into every rendered role prompt and workflow override. */
export const WRITING_STANDARD = `## Writing standard

Use ASD-STE100 Simplified Technical English for prompts, engineer-facing and agent-facing documents, and technical text in all handoffs and documents. Write in the active voice. Give one instruction per sentence. Start each instruction with an action verb. Write words in full. Limit instructions to 20 words and descriptions to 25 words. Use approved words in their approved meanings. Use project terms such as \`session\`, \`chatroom-task\`, and \`handoff\` consistently. Use glossary definitions where they exist. Define new terms and expand abbreviations at first use.

Use the plain-language principles in ISO 24495-1 for user-facing text and for prose in documents and handoffs. This includes summaries and overviews. Put the reader's goal first. Use familiar words and clear labels. Give readers enough information to act. In user-facing handoffs, favor conciseness over grammatical correctness. Apply both sets of rules where their scope overlaps.`;
