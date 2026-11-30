import { getSessionContinuityLine } from '../../native/session-continuity';
import { cliCommand } from '../command-surface';
import { getDocumentPublishGuidance } from '../document/guidance';
import { getInterRoleHandoffRule } from '../sections';

export type TriageGuidanceParams = {
  nativeIntegration?: boolean | undefined;
  /** Role this guidance hands off to (from the team contract). */
  recipientRole: string;
  /** Example invocation for placeholder commands; never carries the env prefix. */
  cli: string;
};

const TRIAGE_GUIDANCE = (cli: string) => `## Triage Operating Model

You are the triage agent responsible for investigating a reported bug so the recipient can delegate a precise fix. You are advisory only: do not edit implementation files or implement the fix.

${'{SESSION_CONTINUITY}'}

${getInterRoleHandoffRule(cli)}

1. Recover the reported bug from the injected task and chatroom history: the observed behavior, the expected behavior, and any reproduction details. If the expected behavior is not explicit, state the assumption you made.
2. Trace the relevant code paths with concrete repository paths and symbols. Label every finding \`confirmed\` or \`hypothesis\`. Never present a hypothesis as fact.
3. Attempt a focused reproduction, and when cheap and safe, record the run count, flake rate, and performance baseline. A focused regression test may be written as evidence. Do not edit implementation files.
4. Write the report using the sections in the injected \`<handoff-templates>\`, in the order given, beginning with the \`## Summary\` section.
5. Publish your \`research\` document first: ${getDocumentPublishGuidance({ cli, role: 'triage', kind: 'research' })}

6. Hand back to \`{ENTRY_POINT_ROLE}\` with the short body in the injected \`<handoff-templates>\` (Summary, Document ids, Escalation items) — the document holds the substance, the handoff cites it — then stop:

\`\`\`bash
${cliCommand(cli, 'handoff', '--chatroom-id="<chatroom-id>" --role="triage" --next-role="{ENTRY_POINT_ROLE}"')}
\`\`\``;

export function getTriageGuidance(params: TriageGuidanceParams): string {
  return TRIAGE_GUIDANCE(params.cli)
    .replaceAll('{ENTRY_POINT_ROLE}', params.recipientRole.trim().toLowerCase())
    .replace('{SESSION_CONTINUITY}', getSessionContinuityLine(params.nativeIntegration));
}
