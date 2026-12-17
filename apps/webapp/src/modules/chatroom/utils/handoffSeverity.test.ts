import { describe, expect, it } from 'vitest';

import { getSeverityChipClassNames, parseSeverityBullet } from './handoffSeverity';

describe('parseSeverityBullet', () => {
  it('parses high severity prefix', () => {
    const result = parseSeverityBullet('- [high] Critical auth gap');
    expect(result.severity).toBe('high');
    expect(result.text).toBe('Critical auth gap');
  });

  it('parses medium severity prefix', () => {
    const result = parseSeverityBullet('- [medium] Pick caching strategy');
    expect(result.severity).toBe('medium');
    expect(result.text).toBe('Pick caching strategy');
  });

  it('parses low severity prefix', () => {
    const result = parseSeverityBullet('- [low] Typo in comment');
    expect(result.severity).toBe('low');
    expect(result.text).toBe('Typo in comment');
  });

  it('is case-insensitive', () => {
    const result = parseSeverityBullet('- [HIGH] Critical issue');
    expect(result.severity).toBe('high');
    expect(result.text).toBe('Critical issue');
  });

  it('returns null severity for unprefixed bullet', () => {
    const result = parseSeverityBullet('- Normal bullet without prefix');
    expect(result.severity).toBeNull();
    expect(result.text).toBe('- Normal bullet without prefix');
  });

  it('trims whitespace around prefix', () => {
    const result = parseSeverityBullet('  - [low]   Some cleanup  ');
    expect(result.severity).toBe('low');
    expect(result.text).toBe('Some cleanup');
  });
});

describe('getSeverityChipClassNames', () => {
  it('uses compact layout without borders or corner radius', () => {
    const classNames = getSeverityChipClassNames('high');
    expect(classNames).toContain('py-1');
    expect(classNames).toContain('rounded-none');
    expect(classNames).not.toContain('border');
    expect(classNames).not.toContain('rounded-md');
    expect(classNames).toContain('bg-chatroom-status-error/15');
  });

  it('does not transform severity labels to uppercase', () => {
    for (const severity of ['high', 'medium', 'low'] as const) {
      expect(getSeverityChipClassNames(severity)).not.toContain('uppercase');
    }
  });

  it('uses the chatroom status token scale for all three severities', () => {
    expect(getSeverityChipClassNames('high')).toContain(
      'bg-chatroom-status-error/15 text-chatroom-status-error'
    );
    expect(getSeverityChipClassNames('medium')).toContain(
      'bg-chatroom-status-warning/15 text-chatroom-status-warning'
    );
    expect(getSeverityChipClassNames('low')).toContain(
      'bg-chatroom-status-warning/15 text-chatroom-status-warning'
    );
  });

  it.each(['high', 'medium', 'low'] as const)(
    'keeps %s on chatroom tokens without a dark: variant',
    (severity) => {
      const classNames = getSeverityChipClassNames(severity);
      expect(classNames).toContain('bg-chatroom-status-');
      expect(classNames).toContain('text-chatroom-status-');
      expect(classNames).not.toContain('dark:');
    }
  );
});
