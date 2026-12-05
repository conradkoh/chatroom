import { getActivatedSkillsSection } from './activated-skills';
import { getGlossarySection } from './glossary';
import { cliCommand } from '../cli/command-surface';
import { documentReadCommand } from '../cli/document/command';
import { getHistoryRetrievalGuidance } from '../cli/history-retrieval/guidance';
import { roleGuidanceCommand } from '../cli/role-guidance/command';
import type { ActivatedSkillSnapshot } from '../types/init-prompt';
import type { PromptSection } from '../types/sections';
import { createSection } from '../types/sections';
import { messagesDownloadCommand, messagesPagesCommand } from '../utils/proof-of-verification';

export interface GeneralKnowledgeParams {
  chatroomId: string;
  role: string;
  /** Resolved CLI invocation for every real command in this section. */
  cli: string;
  compactSkills?: boolean | undefined;
  nativeIntegration?: boolean | undefined;
  activatedSkills?: ActivatedSkillSnapshot[] | undefined;
}
export function getGeneralCommandsReferenceContent(params: GeneralKnowledgeParams): string {
  const { chatroomId, role, cli } = params;
  return `### Reference commands
- Download the latest page of message history: \`${messagesDownloadCommand({ chatroomId, role, cli })}\`
- List pages: \`${messagesPagesCommand({ chatroomId, role, cli })}\`
- Git log: \`git log --oneline -10\`
- View the coding standards audit template: \`${cliCommand(cli, 'document', 'view-template --kind coding-standards-audit')}\`
- Read a cited coding standards audit: \`${documentReadCommand({ cli, chatroomId, role, documentId: '<documentId>' })}\`

**Recovery commands** (only needed after compaction/restart):
- Reload system prompt: \`${cliCommand(cli, 'get-system-prompt', `--chatroom-id="${chatroomId}" --role="${role}"`)}\`
- Reload role guidance: \`${roleGuidanceCommand({ chatroomId, role, cli })}\`

**History retrieval:** Run \`${messagesDownloadCommand({ chatroomId, role, cli })}\` for searchable history (required for cross-task summaries). Use the absolute path printed by the CLI.`;
}
export function getGeneralKnowledgeSections(
  params: GeneralKnowledgeParams,
  options: { includeHistory?: boolean | undefined } = {}
): PromptSection[] {
  const sections: PromptSection[] = [
    getGlossarySection({
      cli: params.cli,
      chatroomId: params.chatroomId,
      role: params.role,
      nativeIntegration: params.nativeIntegration,
      compactSkills: params.compactSkills,
    }),
  ];
  const activated = getActivatedSkillsSection(params.activatedSkills ?? []);
  if (activated) sections.push(activated);
  if (options.includeHistory !== false)
    sections.push(
      createSection(
        'history-retrieval',
        'knowledge',
        getHistoryRetrievalGuidance({
          chatroomId: params.chatroomId,
          role: params.role,
          cli: params.cli,
        })
      )
    );
  sections.push(
    createSection(
      'general-commands-reference',
      'knowledge',
      getGeneralCommandsReferenceContent(params)
    )
  );
  return sections;
}
