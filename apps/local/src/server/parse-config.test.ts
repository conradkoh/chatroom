import { describe, it, expect, beforeEach } from 'vitest';

import { parseLocalConfig } from './parse-config.js';

const REPO = '/repo';

describe('parseLocalConfig', () => {
  beforeEach(() => {
    delete process.env.LOCAL_MANAGER_PORT;
    delete process.env.LOCAL_OPEN_BROWSER;
  });

  it('uses default manager port when no flags or env', () => {
    const cfg = parseLocalConfig(REPO, ['node', 'cli.ts']);
    expect(cfg.managerPort).toBe(3847);
    expect(cfg.repoRoot).toBe(REPO);
  });

  it('reads CLI flag', () => {
    const cfg = parseLocalConfig(REPO, ['node', 'cli.ts', '--manager-port', '4000']);
    expect(cfg.managerPort).toBe(4000);
  });

  it('reads env var', () => {
    process.env.LOCAL_MANAGER_PORT = '4100';
    const cfg = parseLocalConfig(REPO, ['node', 'cli.ts']);
    expect(cfg.managerPort).toBe(4100);
  });

  it('CLI flag overrides env var', () => {
    process.env.LOCAL_MANAGER_PORT = '4100';
    const cfg = parseLocalConfig(REPO, ['node', 'cli.ts', '--manager-port', '4200']);
    expect(cfg.managerPort).toBe(4200);
  });

  it('ignores invalid manager port and uses fallback', () => {
    const cfg = parseLocalConfig(REPO, ['node', 'cli.ts', '--manager-port', 'abc']);
    expect(cfg.managerPort).toBe(3847);
  });

  describe('browser auto-open', () => {
    it('does not open the browser when launched with no flag and no env (pnpm dev)', () => {
      const cfg = parseLocalConfig(REPO, ['node', 'cli.ts']);
      expect(cfg.openBrowser).toBe(false);
    });

    it('opens the browser when --open-browser is present (pnpm local)', () => {
      const cfg = parseLocalConfig(REPO, ['node', 'cli.ts', '--open-browser']);
      expect(cfg.openBrowser).toBe(true);
    });

    it('opens the browser when LOCAL_OPEN_BROWSER=1', () => {
      process.env.LOCAL_OPEN_BROWSER = '1';
      const cfg = parseLocalConfig(REPO, ['node', 'cli.ts']);
      expect(cfg.openBrowser).toBe(true);
    });

    it('keeps the browser closed when LOCAL_OPEN_BROWSER is not 1', () => {
      process.env.LOCAL_OPEN_BROWSER = '0';
      const cfg = parseLocalConfig(REPO, ['node', 'cli.ts']);
      expect(cfg.openBrowser).toBe(false);
    });

    it('reads the open flag together with a user-supplied manager port', () => {
      const cfg = parseLocalConfig(REPO, [
        'node',
        'cli.ts',
        '--open-browser',
        '--manager-port',
        '4000',
      ]);
      expect(cfg.managerPort).toBe(4000);
      expect(cfg.openBrowser).toBe(true);
    });
  });
});
