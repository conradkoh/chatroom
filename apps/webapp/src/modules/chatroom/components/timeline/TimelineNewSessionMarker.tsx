'use client';

import { RotateCcw } from 'lucide-react';

import { TIMELINE_NEW_SESSION_MARKER } from './timelineRowStyles';

/** The one wording for the marker: the tooltip and the accessible name must match. */
// Exported so the unit test pins the tooltip and accessible-name wording.
// fallow-ignore-next-line unused-export
export const NEW_SESSION_MARKER_LABEL = 'Started a new session';

/**
 * Marks the user message that opened a new session. Visible without interaction, never focusable,
 * and read as one labelled graphic by assistive technology.
 */
export function TimelineNewSessionMarker() {
  return (
    <span
      data-testid="timeline-new-session-marker"
      role="img"
      aria-label={NEW_SESSION_MARKER_LABEL}
      title={NEW_SESSION_MARKER_LABEL}
      className={TIMELINE_NEW_SESSION_MARKER}
    >
      <RotateCcw size={12} aria-hidden="true" />
    </span>
  );
}
