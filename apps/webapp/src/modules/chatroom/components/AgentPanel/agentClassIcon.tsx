'use client';

import { getAgentRoleClass } from '@workspace/shared/domain/agent-role';
import {
  AGENT_ROLE_CLASS_LABELS,
  UNCLASSIFIED_AGENT_ROLE_CLASS_LABEL,
  type AgentRoleClass,
} from '@workspace/shared/domain/agent-role-class';
import {
  DraftingCompass,
  Network,
  ShieldCheck,
  Telescope,
  Wrench,
  type LucideIcon,
} from 'lucide-react';

/**
 * One glyph per class, chosen for what the class does rather than for decoration:
 * coordination routes work, planning designs it, exploration looks, review judges,
 * work changes.
 */
const AGENT_ROLE_CLASS_ICONS: Record<AgentRoleClass, LucideIcon> = {
  coordination: Network,
  planning: DraftingCompass,
  exploration: Telescope,
  review: ShieldCheck,
  work: Wrench,
};

/** The class label shown to assistive tech; `Unclassified` is the no-class group. */
export function getAgentRoleClassLabel(role: string): string {
  const roleClass = getAgentRoleClass(role);
  return roleClass === undefined
    ? UNCLASSIFIED_AGENT_ROLE_CLASS_LABEL
    : AGENT_ROLE_CLASS_LABELS[roleClass];
}

/**
 * The class marker on one agent row. Decorative by design: the row's accessible name
 * carries the class label, so the glyph is `aria-hidden` and never adds a tab stop.
 * A role with no class renders nothing rather than a misleading glyph.
 */
export function AgentClassIcon({ role }: { role: string }) {
  const roleClass = getAgentRoleClass(role);
  if (roleClass === undefined) return null;
  const Icon = AGENT_ROLE_CLASS_ICONS[roleClass];
  return (
    <Icon
      aria-hidden
      data-testid={`agent-class-glyph-${role}`}
      className="size-3 shrink-0 text-chatroom-text-muted"
    />
  );
}
