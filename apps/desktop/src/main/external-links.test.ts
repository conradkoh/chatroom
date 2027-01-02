import { describe, expect, it } from 'vitest';

import { classifyNavigation, classifyWindowOpen } from './external-links';

describe('classifyNavigation', () => {
  it('allows same-origin navigation', () => {
    expect(classifyNavigation('http://localhost:3000', 'http://localhost:3000/c/1')).toBe('allow');
  });

  it('opens other origins in the system browser', () => {
    expect(classifyNavigation('http://localhost:3000', 'https://github.com/x')).toBe(
      'open-external'
    );
    expect(classifyNavigation('http://localhost:3000', 'http://localhost:4000/x')).toBe(
      'open-external'
    );
    expect(classifyNavigation('http://localhost:3000', 'https://localhost:3000/x')).toBe(
      'open-external'
    );
  });

  it('ignores non-http(s) and invalid targets', () => {
    expect(classifyNavigation('http://localhost:3000', 'mailto:a@b.c')).toBe('ignore');
    expect(classifyNavigation('http://localhost:3000', 'javascript:alert(1)')).toBe('ignore');
    expect(classifyNavigation('http://localhost:3000', 'not a url')).toBe('ignore');
  });
});

describe('classifyWindowOpen', () => {
  it('opens http(s) targets in the system browser', () => {
    expect(classifyWindowOpen('http://localhost:3000/c/1')).toBe('open-external');
    expect(classifyWindowOpen('https://github.com/x')).toBe('open-external');
  });

  it('ignores non-http(s) targets', () => {
    expect(classifyWindowOpen('javascript:alert(1)')).toBe('ignore');
    expect(classifyWindowOpen('file:///tmp/x')).toBe('ignore');
  });
});
