import { getCliInvocation } from '../cli/command-surface';
import {
  getDocumentBodyIntro,
  getDocumentHandoffBody,
  getDocumentPublishGuidance,
} from '../cli/document/guidance';
import { handoffCommand } from '../cli/handoff/command';
import type { HandoffTemplateQuery } from '../cli/handoff-templates/contracts';
import { getCodingStandardsAuditCitationBlock } from '../utils/coding-standards-audit';

/** Body for an entry point delegating a prompt-text design to the prompt engineer. */
export function getEntryPointToPromptEngineerHandoffTemplate(query: HandoffTemplateQuery): string {
  const exampleCli = getCliInvocation({
    surface: query.commandSurface ?? 'main',
    convexUrl: undefined,
  });
  const entryPoint = query.fromRole;

  return `The automatically injected \`<user-message>\` is the authoritative request. Pass the agent behavior the prompt must produce, stop producing, or hand off differently. Name the roles and teams affected, with the responsibility each role owns and the context each role receives through its handoff. Include observed agent output that motivates the change; quote only the lines that carry the signal, and redact secrets as \`<REDACTED>\`. List the prompt files or symbols already suspected. List the constraints: prior decisions and the specialist decisions already accepted. Ask the prompt engineer for a prompt-change brief only: do not edit files, run builds, tests, or snapshot updates, or publish plans.

### Writing standard context

List what each affected role writes. Name the prompt paths that give those roles writing instructions. State which roles receive the shared writing rule. Record any coverage gap you found in the grounding.

### When to use the prompt engineer

Use it when agent-facing prompt text (role identity, role guidance, team context, handoff templates, or routing and delegation prose) needs a design decision:
- a new role's prompt text;
- a rewording that changes what an agent does or hands off;
- an edit to prompt text that several roles or teams render.

Skip it for a mechanical edit of already-decided text: a typo, a renamed identifier, or a snapshot update for agreed text. When the change also alters a handoff contract, API, or schema, \`architect\` designs that first.

After designing, the prompt engineer must return the prompt-change brief to \`${entryPoint}\` with the normal handoff command.

\`\`\`bash
${handoffCommand({
  chatroomId: '<chatroom-id>',
  role: entryPoint,
  nextRole: 'prompt-engineer',
  cli: exampleCli,
})}
\`\`\``;
}

/** Body for the prompt engineer returning its prompt-change brief to the entry role. */
export function getPromptEngineerToEntryPointHandoffTemplate(query: HandoffTemplateQuery): string {
  const exampleCli = getCliInvocation({
    surface: query.commandSurface ?? 'main',
    convexUrl: undefined,
  });
  const entryPoint = query.toRole;

  return `${getDocumentPublishGuidance({ cli: exampleCli, chatroomId: query.chatroomId, role: 'prompt-engineer', kind: 'design' })}

${getDocumentBodyIntro('design')}

The prompt engineer is advisory: do not edit files, run builds, tests, or snapshot updates, or publish plans. Decide the wording yourself; do not hand \`${entryPoint}\` alternative drafts. Cite concrete paths and symbols. If nothing must change, or the requested change would make a prompt contradict itself or another rule, say so in \`## Summary\`. Write exactly \`No change proposed.\` under \`## Proposed text\`, and explain why. Use the exact sections below, in this order.

## Summary
<state the behavior change in two to four sentences and whether text is proposed>

## Roles and responsibilities
<one line per role the change touches: the role, the responsibility it owns, and the outcome it hands to another role>

## Cross-role interactions
<the high-level sequence: which role produces work for which other role, in what order, and what each interaction must carry. Write exactly \`None observed.\` when the change crosses no role boundary>

## Handoff context audit
<for each receiving role, give the context it actually gets through the handoff. Say how it learns the decisions made before it. Name where an assumption about missing context can start. Write exactly \`None observed.\` when the change crosses no role boundary>

## Prompt surfaces affected
<one line per changed path: the path, the unit that owns it (for example a team folder or a shared module), and its kind. Kinds are role identity, role guidance, team context, handoff template, routing or delegation prose>

## Proposed text
<For each path, show the current excerpt. Give the exact replacement text. Use concise, positive instructions. Use a negative rule only for a strict prohibition. For each affected role, name the shared writing rule it receives or give exact text to close the gap.>

## Structured handoff updates
<for each grounding document or handoff template that must change, give its path and the section names to add, remove, or reword. Give the content each receiving role needs. Write exactly \`None required.\` when no information must survive a role change>

## Audit test
<for the cross-role test to add or update, give its path, the roles and handoff order it encodes, and the context each role receives. Name the false assumption it must fail on. Write exactly \`None required.\` when the change crosses no role boundary>

## Cross-team effect
<each team and role whose rendered prompt changes, and why. An edit to one team's own prompt must change no other team. Write exactly \`None observed.\` when only the named unit changes>

## Snapshots and guards affected
<each snapshot or test that changes or must stay unchanged, and the import or isolation rule the change must respect>

## Acceptance criteria
<testable statements, one per bullet, each naming the rendered prompt and the text it must or must not contain>

## Open questions
<only a product-scope question for \`product-manager\`, a contract or schema question for \`architect\`, or an item that meets the escalation criteria for \`user\`. Write exactly \`None observed.\` if none remain>

## Work completed
<paths, decision records and documentation, and snapshots inspected, with what each showed>

### Pass the approved text to implementation

Entry point, read the cited design. Cite its version under Documents in the next work package. If you delegate to a builder, give the builder the exact wording and its acceptance checks.

${getDocumentHandoffBody({ kind: 'design', summaryPrompt: 'the behaviour change the prompt text must produce and the files it lands in', auditCitation: getCodingStandardsAuditCitationBlock() })}

\`\`\`bash
${handoffCommand({
  chatroomId: '<chatroom-id>',
  role: 'prompt-engineer',
  nextRole: entryPoint,
  cli: exampleCli,
})}
\`\`\``;
}
