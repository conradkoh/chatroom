import { getNativeCommandsReferenceSection } from '../sections/commands-reference';
import { getGeneralKnowledgeSections } from '../sections/general-knowledge';
import { getRoleGuidanceSection } from '../sections/role-guidance';
import { getRoleDescriptionSection, getRoleTitleSection } from '../sections/role-identity';
import { buildSelectorContext } from '../selector-context';
import type { InitPromptInput } from '../types/init-prompt';
import { composeSections } from '../types/sections';

/** Slim init for native harnesses: title, glossary, role guidance, commands + recovery. */
export function composeNativeSystemPrompt(input: InitPromptInput): string {
  const {
    chatroomId,
    role,
    teamId,
    teamName,
    teamRoles,
    teamEntryPoint,
    convexUrl,
    commandSurface,
  } = input;

  const selectorCtx = buildSelectorContext({
    role,
    teamRoles,
    teamId,
    teamName,
    teamEntryPoint,
    convexUrl,
    commandSurface,
    chatroomId,
    agentType: input.agentType,
    nativeIntegration: true,
  });

  const sections = [
    getRoleTitleSection(selectorCtx),
    getRoleDescriptionSection(selectorCtx),
    ...getGeneralKnowledgeSections(
      {
        cli: selectorCtx.cli,
        chatroomId,
        role,
        nativeIntegration: true,
        compactSkills: true,
      },
      { includeHistory: false }
    ),
    getRoleGuidanceSection(selectorCtx),
    getNativeCommandsReferenceSection({ chatroomId, role, cli: selectorCtx.cli }),
  ];

  return composeSections(sections);
}
