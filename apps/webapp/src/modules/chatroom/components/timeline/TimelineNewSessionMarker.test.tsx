import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { NEW_SESSION_MARKER_LABEL, TimelineNewSessionMarker } from './TimelineNewSessionMarker';
import { TIMELINE_NEW_SESSION_MARKER } from './timelineRowStyles';

describe('TimelineNewSessionMarker', () => {
  it('is one labelled graphic with one wording for the tooltip and the name', () => {
    render(<TimelineNewSessionMarker />);
    const marker = screen.getByTestId('timeline-new-session-marker');
    expect(marker).toHaveAttribute('role', 'img');
    expect(marker).toHaveAccessibleName(NEW_SESSION_MARKER_LABEL);
    expect(marker).toHaveAttribute('title', NEW_SESSION_MARKER_LABEL);
    expect(NEW_SESSION_MARKER_LABEL).toBe('Started a new session');
  });

  it('uses the semantic amber token and no palette colour', () => {
    render(<TimelineNewSessionMarker />);
    const marker = screen.getByTestId('timeline-new-session-marker');
    expect(marker).toHaveClass(...TIMELINE_NEW_SESSION_MARKER.split(' '));
    expect(TIMELINE_NEW_SESSION_MARKER).toContain('text-chatroom-status-warning');
    expect(TIMELINE_NEW_SESSION_MARKER).not.toMatch(/yellow|amber-\d|#[0-9a-f]{3,8}/i);
  });

  it('hides the glyph from assistive technology and is not focusable', () => {
    render(<TimelineNewSessionMarker />);
    const marker = screen.getByTestId('timeline-new-session-marker');
    const svg = marker.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('width', '12');
    expect(marker).not.toHaveAttribute('tabindex');
    expect(screen.queryByRole('button')).toBeNull();
  });
});
