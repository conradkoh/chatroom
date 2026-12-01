export type LaunchConfig = {
  repoRoot: string;
  managerPort: number;
  /** Open the manager URL in the OS browser once the server is listening. Off by default. */
  openBrowser: boolean;
};

function parsePort(value: string | undefined, fallback: number): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return fallback;
  return n;
}

function readFlag(argv: string[], name: string): string | undefined {
  const idx = argv.indexOf(`--${name}`);
  if (idx === -1) return undefined;
  return argv[idx + 1];
}

function hasFlag(argv: string[], name: string): boolean {
  return argv.includes(`--${name}`);
}

export function parseLocalConfig(repoRoot: string, argv: string[] = process.argv): LaunchConfig {
  const managerPort = parsePort(
    readFlag(argv, 'manager-port') ?? process.env.LOCAL_MANAGER_PORT,
    3847
  );
  const openBrowser = hasFlag(argv, 'open-browser') || process.env.LOCAL_OPEN_BROWSER === '1';
  return { repoRoot, managerPort, openBrowser };
}
