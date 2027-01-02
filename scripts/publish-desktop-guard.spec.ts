import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'bun:test';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE_WORKFLOW_PATH = join(REPO_ROOT, '.github/workflows/publish-desktop.yml');
const CI_WORKFLOW_PATH = join(REPO_ROOT, '.github/workflows/ci.yml');
const BUILDER_CONFIG_PATH = join(REPO_ROOT, 'apps/desktop/electron-builder.yml');
const DESKTOP_MANIFEST_PATH = join(REPO_ROOT, 'apps/desktop/package.json');

const CHECK_VERSION_JOB = 'check-version';
const BUILD_JOB = 'build';
const RELEASE_JOB = 'release';

type RecordValue = Record<string, unknown>;
type Step = {
  name?: string;
  id?: string;
  if?: string;
  run?: string;
  uses?: string;
  with?: RecordValue;
  env?: RecordValue;
};
type Job = {
  steps: Step[];
  needs?: unknown;
  if?: string;
  runsOn?: unknown;
  permissions?: RecordValue;
  /** The `strategy.matrix.include` entries, which name each leg of the job. */
  matrixInclude?: RecordValue[];
};
type Concurrency = { group?: string; cancelInProgress?: boolean };
type Workflow = { jobs: Record<string, Job>; concurrency?: Concurrency; triggers?: RecordValue };

function asRecord(value: unknown): RecordValue | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as RecordValue)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function readStep(value: unknown): Step {
  const record = asRecord(value) ?? {};
  return {
    name: asString(record.name),
    id: asString(record.id),
    if: asString(record.if),
    run: asString(record.run),
    uses: asString(record.uses),
    with: asRecord(record.with) ?? undefined,
    env: asRecord(record.env) ?? undefined,
  };
}

function readJob(value: unknown): Job {
  const record = asRecord(value) ?? {};
  const steps = Array.isArray(record.steps) ? record.steps.map(readStep) : [];
  const strategy = asRecord(record.strategy);
  const matrix = asRecord(strategy?.matrix);
  const include = Array.isArray(matrix?.include)
    ? matrix.include.map((entry) => asRecord(entry) ?? {})
    : [];
  return {
    steps,
    needs: record.needs,
    if: asString(record.if),
    runsOn: record['runs-on'],
    permissions: asRecord(record.permissions) ?? undefined,
    matrixInclude: include,
  };
}

function readConcurrency(value: unknown): Concurrency | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  return {
    group: asString(record.group),
    cancelInProgress: asBoolean(record['cancel-in-progress']),
  };
}

/**
 * Reads a checked-in workflow YAML as untrusted input and narrows the fields the
 * tests assert. A structural change fails here with one clear message.
 */
function readWorkflow(path: string): Workflow {
  const parsed = asRecord(Bun.YAML.parse(readFileSync(path, 'utf8')));
  if (!parsed) {
    throw new Error(`Expected ${path} to parse to a YAML mapping`);
  }

  const jobRecords = asRecord(parsed.jobs) ?? {};
  const jobs = Object.fromEntries(
    Object.entries(jobRecords).map(([jobName, jobValue]) => [jobName, readJob(jobValue)])
  );

  return {
    jobs,
    concurrency: readConcurrency(parsed.concurrency),
    triggers: asRecord(parsed.on) ?? undefined,
  };
}

function readYamlMapping(path: string): RecordValue {
  const parsed = asRecord(Bun.YAML.parse(readFileSync(path, 'utf8')));
  if (!parsed) {
    throw new Error(`Expected ${path} to parse to a YAML mapping`);
  }
  return parsed;
}

function stepsForJob(workflow: Workflow, jobName: string): Step[] {
  const job = workflow.jobs[jobName];
  if (!job) {
    throw new Error(`Expected workflow job "${jobName}"`);
  }
  return job.steps;
}

function normalizeNeeds(needs: unknown): string[] {
  if (typeof needs === 'string') {
    return [needs];
  }
  return asStringArray(needs);
}

function checkVersionStepOf(workflow: Workflow): Step {
  const step = stepsForJob(workflow, CHECK_VERSION_JOB).find(
    (candidate) => candidate.id === 'version-check'
  );
  if (!step) {
    throw new Error('Expected a check-version step with id "version-check"');
  }
  return step;
}

function releasePublishStepOf(workflow: Workflow): Step {
  const step = stepsForJob(workflow, RELEASE_JOB).find((candidate) =>
    (candidate.run ?? '').includes('gh release create')
  );
  if (!step) {
    throw new Error('Expected a release step that runs "gh release create"');
  }
  return step;
}

function parseStepOutputs(outputPath: string): Record<string, string> {
  const lines = readFileSync(outputPath, 'utf8')
    .split('\n')
    .filter((line) => line.includes('='));
  return Object.fromEntries(
    lines.map((line) => {
      const separator = line.indexOf('=');
      return [line.slice(0, separator), line.slice(separator + 1)];
    })
  );
}

/**
 * Runs the check-version step's inline shell in a temp repo against a stub `git` that
 * reports the given release tags. Returns the step outputs written to `GITHUB_OUTPUT`.
 */
function runCheckVersionStep(localVersion: string, existingRefs: string[]): Record<string, string> {
  const tempDir = mkdtempSync(join(tmpdir(), 'publish-desktop-check-'));
  try {
    mkdirSync(join(tempDir, 'apps/desktop'), { recursive: true });
    writeFileSync(
      join(tempDir, 'apps/desktop/package.json'),
      `${JSON.stringify({ version: localVersion }, null, 2)}\n`
    );
    const outputPath = join(tempDir, 'github-output.txt');
    writeFileSync(outputPath, '');

    // `%b` turns the literal \t and \n escapes into the tab-separated ref lines git prints.
    const gitRefs = existingRefs.map((ref, index) => `sha${index}\\t${ref}`).join('\\n');
    const gitStub = `git() { printf '%b' "${gitRefs}"; }`;
    const script = checkVersionStepOf(readWorkflow(RELEASE_WORKFLOW_PATH)).run ?? '';
    const result = spawnSync('bash', ['-e', '-c', `${gitStub}\n${script}`], {
      cwd: tempDir,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_OUTPUT: outputPath },
    });
    if (result.status !== 0) {
      throw new Error(`check-version step exited with ${result.status}: ${result.stderr}`);
    }

    return parseStepOutputs(outputPath);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

type ReleaseStepResult = {
  status: number | null;
  ghCalls: string[];
  stdout: string;
};

/**
 * Runs the release publish step's inline shell in a temp repo against a stub `git` that
 * reports the given tags and a stub `gh` that records its arguments. The temp repo holds
 * one packaged artifact so `gh release create release-artifacts/*` expands to a real file.
 */
function runReleasePublishStep(localVersion: string, existingRefs: string[]): ReleaseStepResult {
  const tempDir = mkdtempSync(join(tmpdir(), 'publish-desktop-release-'));
  try {
    const artifactDirectory = join(tempDir, 'release-artifacts');
    mkdirSync(artifactDirectory, { recursive: true });
    writeFileSync(join(artifactDirectory, `Chatroom-${localVersion}-mac-arm64.dmg`), '');
    const ghCallsPath = join(tempDir, 'gh-calls.txt');
    writeFileSync(ghCallsPath, '');

    // The stub prints the refs that match the requested pattern, as `git ls-remote --tags`
    // does, so the step's `$TAG` lookup sees only its own tag.
    const refsPath = join(tempDir, 'git-refs.txt');
    writeFileSync(refsPath, existingRefs.length > 0 ? `${existingRefs.join('\n')}\n` : '');
    const gitStub = `git() {
  while IFS= read -r ref; do
    case "$ref" in
      $4) printf '%s\\n' "$ref" ;;
    esac
  done < "${refsPath}"
}`;
    const ghStub = `gh() {
  printf '%s\\n' "$*" >> "${ghCallsPath}"
}`;
    const stubs = [gitStub, ghStub].join('\n');
    const script = releasePublishStepOf(readWorkflow(RELEASE_WORKFLOW_PATH)).run ?? '';
    const result = spawnSync('bash', ['-e', '-c', `${stubs}\n${script}`], {
      cwd: tempDir,
      encoding: 'utf8',
      env: { ...process.env, LOCAL_VERSION: localVersion, GITHUB_SHA: 'trigger-sha' },
    });

    return {
      status: result.status,
      ghCalls: readFileSync(ghCallsPath, 'utf8')
        .split('\n')
        .filter((line) => line.length > 0),
      stdout: result.stdout,
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe('publish-desktop workflow: release trigger and tag guard', () => {
  it('runs on pushes to master and serialises runs without cancelling', () => {
    const workflow = readWorkflow(RELEASE_WORKFLOW_PATH);
    const push = asRecord(workflow.triggers?.push);

    expect(asStringArray(push?.branches)).toEqual(['master']);
    expect(workflow.concurrency).toEqual({
      group: 'publish-desktop-${{ github.ref }}',
      cancelInProgress: false,
    });
  });

  it('defines the check-version, build and release jobs', () => {
    expect(Object.keys(readWorkflow(RELEASE_WORKFLOW_PATH).jobs).sort()).toEqual([
      BUILD_JOB,
      CHECK_VERSION_JOB,
      RELEASE_JOB,
    ]);
  });

  it('releases the first version when no desktop release tag exists', () => {
    expect(runCheckVersionStep('1.179.0', [])).toEqual({
      local_version: '1.179.0',
      latest_tag: '',
      should_release: 'true',
    });
  });

  it('skips a push whose version already has a desktop release tag', () => {
    expect(runCheckVersionStep('1.179.0', ['refs/tags/desktop-v1.179.0'])).toEqual({
      local_version: '1.179.0',
      latest_tag: 'desktop-v1.179.0',
      should_release: 'false',
    });
  });

  it('skips a push whose version is older than the newest release tag', () => {
    expect(
      runCheckVersionStep('1.179.0', ['refs/tags/desktop-v1.178.0', 'refs/tags/desktop-v1.180.0'])
    ).toEqual({
      local_version: '1.179.0',
      latest_tag: 'desktop-v1.180.0',
      should_release: 'false',
    });
  });

  it('releases a version newer than the newest release tag', () => {
    expect(runCheckVersionStep('1.180.0', ['refs/tags/desktop-v1.179.0'])).toEqual({
      local_version: '1.180.0',
      latest_tag: 'desktop-v1.179.0',
      should_release: 'true',
    });
  });

  it('ignores the peeled ref an annotated tag lists and non-desktop tags', () => {
    expect(
      runCheckVersionStep('1.179.0', [
        'refs/tags/desktop-v1.179.0',
        'refs/tags/desktop-v1.179.0^{}',
        'refs/tags/v9.9.9',
      ])
    ).toEqual({
      local_version: '1.179.0',
      latest_tag: 'desktop-v1.179.0',
      should_release: 'false',
    });
  });
});

describe('publish-desktop workflow: platform coverage and fail-closed release', () => {
  it('builds macOS arm64, macOS x64, Linux x64 and Windows x64 on matching runners', () => {
    const build = readWorkflow(RELEASE_WORKFLOW_PATH).jobs[BUILD_JOB];
    const legs = (build?.matrixInclude ?? []).map((entry) => ({
      name: asString(entry.name),
      os: asString(entry.os),
      platform: asString(entry.platform),
      arch: asString(entry.arch),
    }));

    expect(legs).toEqual([
      { name: 'macos-arm64', os: 'macos-15', platform: '--mac', arch: '--arm64' },
      { name: 'macos-x64', os: 'macos-15-intel', platform: '--mac', arch: '--x64' },
      { name: 'linux-x64', os: 'ubuntu-latest', platform: '--linux', arch: '--x64' },
      { name: 'windows-x64', os: 'windows-latest', platform: '--win', arch: '--x64' },
    ]);
    expect(build?.runsOn).toBe('${{ matrix.os }}');
    expect(build?.if).toBe(`needs.${CHECK_VERSION_JOB}.outputs.should_release == 'true'`);
  });

  it('packages each leg with --publish never and the leg platform flags', () => {
    const packageStep = stepsForJob(readWorkflow(RELEASE_WORKFLOW_PATH), BUILD_JOB).find((step) =>
      (step.run ?? '').includes('electron-builder')
    );

    expect(packageStep?.run).toContain('${{ matrix.platform }}');
    expect(packageStep?.run).toContain('${{ matrix.arch }}');
    expect(packageStep?.run).toContain('--publish never');
  });

  it('uploads the packaged artifact for every leg and fails when none exists', () => {
    const uploadStep = stepsForJob(readWorkflow(RELEASE_WORKFLOW_PATH), BUILD_JOB).find((step) =>
      (step.uses ?? '').startsWith('actions/upload-artifact@')
    );

    expect(asString(uploadStep?.with?.name)).toContain('matrix.name');
    expect(asString(uploadStep?.with?.path)).toContain('apps/desktop/dist/package/');
    expect(uploadStep?.with?.['if-no-files-found']).toBe('error');
  });

  it('waits for the build job and never releases after a failed platform build', () => {
    const workflow = readWorkflow(RELEASE_WORKFLOW_PATH);
    const release = workflow.jobs[RELEASE_JOB];

    expect(normalizeNeeds(release?.needs).sort()).toEqual([BUILD_JOB, CHECK_VERSION_JOB]);
    expect(release?.if).toBe(
      `needs.${CHECK_VERSION_JOB}.outputs.should_release == 'true' && needs.${BUILD_JOB}.result == 'success'`
    );
    const jobConditions = [BUILD_JOB, RELEASE_JOB]
      .map((jobName) => workflow.jobs[jobName]?.if ?? '')
      .join(' ');
    expect(jobConditions).not.toContain('always(');
    expect(jobConditions).not.toContain('failure()');
  });

  it('publishes a GitHub Release tagged desktop-v<version> with contents: write', () => {
    const workflow = readWorkflow(RELEASE_WORKFLOW_PATH);
    const release = workflow.jobs[RELEASE_JOB];
    const publishStep = releasePublishStepOf(workflow);
    const run = publishStep.run ?? '';

    expect(release?.permissions).toEqual({ contents: 'write' });
    expect(publishStep.env?.LOCAL_VERSION).toBe(
      `\${{ needs.${CHECK_VERSION_JOB}.outputs.local_version }}`
    );
    expect(run).toContain('TAG="desktop-v$LOCAL_VERSION"');
    expect(run).toContain('gh release create "$TAG" release-artifacts/*');
    expect(run).toMatch(/git ls-remote --tags origin "refs\/tags\/\$TAG"/);
    expect(run).toContain('exit 0');
  });

  it('downloads every desktop-* build artifact into one release directory', () => {
    const downloadStep = stepsForJob(readWorkflow(RELEASE_WORKFLOW_PATH), RELEASE_JOB).find(
      (step) => (step.uses ?? '').startsWith('actions/download-artifact@')
    );

    expect(downloadStep?.with?.pattern).toBe('desktop-*');
    expect(downloadStep?.with?.['merge-multiple']).toBe(true);
    expect(downloadStep?.with?.path).toBe('release-artifacts');
  });
});

describe('publish-desktop workflow: release publish behaviour', () => {
  it('skips the release without calling gh when the tag already exists', () => {
    const result = runReleasePublishStep('1.179.0', ['refs/tags/desktop-v1.179.0']);

    expect(result.status).toBe(0);
    expect(result.ghCalls).toEqual([]);
    expect(result.stdout).toContain('desktop-v1.179.0 already exists; skipping release.');
  });

  it('creates the release with the tag and the downloaded artifacts when no tag exists', () => {
    const result = runReleasePublishStep('1.179.0', ['refs/tags/desktop-v1.178.0']);

    expect(result.status).toBe(0);
    expect(result.ghCalls).toHaveLength(1);
    expect(result.ghCalls[0]).toContain('release create desktop-v1.179.0');
    expect(result.ghCalls[0]).toContain('release-artifacts/Chatroom-1.179.0-mac-arm64.dmg');
    expect(result.ghCalls[0]).toContain('--target trigger-sha');
  });
});

describe('desktop packaging config', () => {
  it('states the version and the platform in every artifact name', () => {
    const builderConfig = readYamlMapping(BUILDER_CONFIG_PATH);

    expect(builderConfig.artifactName).toBe('${productName}-${version}-${os}-${arch}.${ext}');
    expect(asRecord(builderConfig.directories)?.output).toBe('dist/package');
  });

  it('keeps version-one builds unsigned', () => {
    const builderConfig = readYamlMapping(BUILDER_CONFIG_PATH);

    expect(builderConfig.forceCodeSigning).toBe(false);
    expect(asRecord(builderConfig.mac)?.identity).toBe(null);
  });

  it('targets dmg for macOS, AppImage for Linux and nsis for Windows', () => {
    const builderConfig = readYamlMapping(BUILDER_CONFIG_PATH);

    expect(asStringArray(asRecord(builderConfig.mac)?.target)).toEqual(['dmg']);
    expect(asStringArray(asRecord(builderConfig.linux)?.target)).toEqual(['AppImage']);
    expect(asStringArray(asRecord(builderConfig.win)?.target)).toEqual(['nsis']);
  });

  it('ships only the built bundles because Vite bundles every import', () => {
    const manifest = asRecord(JSON.parse(readFileSync(DESKTOP_MANIFEST_PATH, 'utf8')));
    const builderConfig = readYamlMapping(BUILDER_CONFIG_PATH);

    expect(manifest?.dependencies).toBeUndefined();
    expect(asStringArray(builderConfig.files)).toEqual([
      'package.json',
      'dist/main/**',
      'dist/preload/**',
      'dist/renderer/**',
    ]);
    expect(asString(manifest?.main)).toBe('dist/main/main.js');
  });
});

describe('ci workflow: desktop workspace coverage', () => {
  it('typechecks the desktop workspace in the static job', () => {
    const typecheckStep = stepsForJob(readWorkflow(CI_WORKFLOW_PATH), 'static').find((step) =>
      (step.run ?? '').includes('turbo run typecheck')
    );

    expect(typecheckStep?.run).toContain('--filter=@workspace/desktop');
  });

  it('adds the desktop workspace to the test matrix with its directory', () => {
    const testJob = readWorkflow(CI_WORKFLOW_PATH).jobs.test;
    const desktopEntry = (testJob?.matrixInclude ?? []).find((entry) => entry.name === 'desktop');

    expect(desktopEntry).toEqual({ name: 'desktop', dir: 'apps/desktop', shard: '1/1' });
    const runStep = (testJob?.steps ?? []).find((step) => (step.run ?? '').includes('vitest run'));
    expect(runStep?.run).toBe(
      'pnpm --dir ${{ matrix.dir }} exec vitest run --shard=${{ matrix.shard }}'
    );
  });
});
