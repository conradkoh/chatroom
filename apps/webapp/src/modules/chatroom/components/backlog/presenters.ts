import type { BacklogItem } from './types';

/**
 * Returns label and CSS classes for a backlog item status badge.
 */
export function getBacklogStatusBadge(status: BacklogItem['status']): {
  label: string;
  classes: string;
} {
  switch (status) {
    case 'backlog':
      return {
        label: 'Backlog',
        classes: 'bg-chatroom-text-muted/15 text-chatroom-text-muted',
      };
    case 'pending_user_review':
      return {
        label: 'Pending Review',
        classes: 'bg-chatroom-status-purple/15 text-chatroom-status-purple',
      };
    case 'closed':
      return {
        label: 'Closed',
        classes: 'bg-chatroom-text-muted/15 text-chatroom-text-muted',
      };
    default:
      return {
        label: status,
        classes: 'bg-chatroom-text-muted/15 text-chatroom-text-muted',
      };
  }
}

/**
 * Returns label and CSS classes for a scoring badge (complexity or value).
 * - Complexity: C:L / C:M / C:H
 * - Value: V:L / V:M / V:H
 */
export function getScoringBadge(
  type: 'complexity' | 'value',
  level: 'low' | 'medium' | 'high'
): { label: string; classes: string } {
  const colors = {
    low: 'bg-chatroom-status-success/15 text-chatroom-status-success',
    medium: 'bg-chatroom-status-warning/15 text-chatroom-status-warning',
    high: 'bg-chatroom-status-error/15 text-chatroom-status-error',
  };
  const labels = {
    complexity: { low: 'C:L', medium: 'C:M', high: 'C:H' },
    value: { low: 'V:L', medium: 'V:M', high: 'V:H' },
  };
  return {
    label: labels[type][level],
    classes: colors[level],
  };
}
