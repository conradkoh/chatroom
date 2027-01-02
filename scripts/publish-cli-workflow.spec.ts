import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'bun:test';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW_PATH = join(REPO_ROOT, '.github/workflows/publish-cli.yml');

const CHECK_VERSION_JOB = 'check-version';
const CLI_TESTS_JOB = 'cli-tests';
const PUBLISH_JOB = 'publish';
const PUBLISH_STEP_NAME = 'Publish to npm';
const STAGING_STEP_NAME = 'Prepare npm publish staging';
const GUARD_STEP_ID = 'registry-guard';
const GUARD_STEP_NAME = 'Skip when the registry already has this version';

type RecordValue = Record<string, unknown>;
type Step = { name?: string; id?: string; if?: string; run?: string; uses?: string };
type Job = { steps: Step[]; needs?: unknown; if?: string };
type Concurrency = { group?: string; cancelInProgress?: boolean };
type Workflow = { jobs: Record<string, Job>; concurrency?: Concurrency };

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

function readStep(value: unknown): Step {
  const record = asRecord(value) ?? {};
  return {
    name: asString(record.name),
    id: asString(record.id),
    if: asString(record.if),
    run: asString(record.run),
    uses: asString(record.uses),
  };
}

function readJob(value: unknown): Job {
  const record = asRecord(value) ?? {};
  const steps = Array.isArray(record.steps) ? record.steps.map(readStep) : [];
  return { steps, needs: record.needs, if: asString(record.if) };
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
 * Reads the checked-in workflow YAML as untrusted input and narrows the fields the
 * tests assert. A structural change fails here with one clear message.
 */
function readWorkflow(): Workflow {
  const parsed = asRecord(Bun.YAML.parse(readFileSync(WORKFLOW_PATH, 'utf8')));
  if (!parsed) {
    throw new Error(`Expected ${WORKFLOW_PATH} to parse to a YAML mapping`);
  }

  const jobRecords = asRecord(parsed.jobs) ?? {};
  const jobs = Object.fromEntries(
    Object.entries(jobRecords).map(([jobName, jobValue]) => [jobName, readJob(jobValue)])
  );

  return { jobs, concurrency: readConcurrency(parsed.concurrency) };
}

/** Returns the `needs` list for one job. GitHub accepts a string or a list. */
function needsList(workflow: Workflow, jobName: string): string[] {
  const needs = workflow.jobs[jobName]?.needs;
  if (Array.isArray(needs)) {
    return needs.filter((entry): entry is string => typeof entry === 'string');
  }
  return typeof needs === 'string' ? [needs] : [];
}

function stepsForJob(workflow: Workflow, jobName: string): Step[] {
  const job = workflow.jobs[jobName];
  if (!job) {
    throw new Error(`Expected workflow job "${jobName}"`);
  }
  return job.steps;
}

function indexOfStepNamed(steps: Step[], name: string): number {
  return steps.findIndex((step) => step.name === name);
}

function guardStepOf(workflow: Workflow): Step {
  const guardStep = stepsForJob(workflow, PUBLISH_JOB).find((step) => step.id === GUARD_STEP_ID);
  if (!guardStep) {
    throw new Error(`Expected a publish step with id "${GUARD_STEP_ID}"`);
  }
  return guardStep;
}

function publishStepOf(workflow: Workflow): Step {
  const publishStep = stepsForJob(workflow, PUBLISH_JOB).find(
    (step) => step.name === PUBLISH_STEP_NAME
  );
  if (!publishStep) {
    throw new Error(`Expected a publish step named "${PUBLISH_STEP_NAME}"`);
  }
  return publishStep;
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
 * Runs the guard step's inline shell against a stub `npm` and returns the step outputs
 * it writes to `GITHUB_OUTPUT`. `registryVersion` is null to simulate a failed lookup.
 */
function runGuardStep(step: Step, registryVersion: string | null): Record<string, string> {
  const localVersion = '1.2.3';
  const tempDir = mkdtempSync(join(tmpdir(), 'publish-cli-guard-'));
  try {
    const outputPath = join(tempDir, 'github-output.txt');
    writeFileSync(outputPath, '');

    const script = (step.run ?? '').replace(
      /\$\{\{\s*needs\.check-version\.outputs\.local_version\s*\}\}/g,
      localVersion
    );
    const npmStub =
      registryVersion === null
        ? 'npm() { return 1; }'
        : `npm() { printf '%s\\n' '${registryVersion}'; }`;
    const result = spawnSync('bash', ['-e', '-c', `${npmStub}\n${script}`], {
      cwd: tempDir,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_OUTPUT: outputPath },
    });
    if (result.status !== 0) {
      throw new Error(`guard step exited with ${result.status}: ${result.stderr}`);
    }

    return parseStepOutputs(outputPath);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

type NpmStubResult = { stdout: string; stderr: string; status: number };
type PublishStepResult = { status: number; stdout: string; npmArgs: string };

/**
 * Runs the publish step's inline shell against a stub `npm` that prints the given
 * stdout and stderr text and exits with the given status. The stub records its
 * arguments so tests can pin the publish invocation, and the result keeps the
 * step's own stdout so tests can pin what reaches the workflow log.
 * `local_version` is 1.2.3 and `npm_version` is 1.2.2.
 */
function runPublishStep(step: Step, npmResult: NpmStubResult): PublishStepResult {
  const localVersion = '1.2.3';
  const npmVersion = '1.2.2';
  const tempDir = mkdtempSync(join(tmpdir(), 'publish-cli-publish-'));
  try {
    const npmArgsPath = join(tempDir, 'npm-args.txt');
    writeFileSync(npmArgsPath, '');
    writeFileSync(join(tempDir, 'npm-stdout.txt'), npmResult.stdout);
    writeFileSync(join(tempDir, 'npm-stderr.txt'), npmResult.stderr);

    const script = (step.run ?? '')
      .replace(/\$\{\{\s*needs\.check-version\.outputs\.local_version\s*\}\}/g, localVersion)
      .replace(/\$\{\{\s*needs\.check-version\.outputs\.npm_version\s*\}\}/g, npmVersion);
    const npmStub = [
      'npm() {',
      '  echo "$*" > npm-args.txt',
      '  cat npm-stdout.txt',
      '  cat npm-stderr.txt >&2',
      `  return ${npmResult.status}`,
      '}',
    ].join('\n');
    const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', `${npmStub}\n${script}`], {
      cwd: tempDir,
      encoding: 'utf8',
    });

    return {
      status: result.status ?? -1,
      stdout: result.stdout,
      npmArgs: readFileSync(npmArgsPath, 'utf8').trim(),
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe('publish-cli workflow: registry guard shape', () => {
  it('keeps the check-version and publish job names for the required status check', () => {
    expect(Object.keys(readWorkflow().jobs).sort()).toEqual([
      CHECK_VERSION_JOB,
      CLI_TESTS_JOB,
      PUBLISH_JOB,
    ]);
  });

  it('still computes should_publish from a numeric version comparison', () => {
    const checkStep = stepsForJob(readWorkflow(), CHECK_VERSION_JOB).find(
      (step) => step.id === 'version-check'
    );
    const run = checkStep?.run ?? '';

    expect(run).toContain('local_version=');
    expect(run).toContain('should_publish=');
    expect(run).toMatch(/local\[\d\] > npm\[\d\]/);
  });

  it('re-reads npm for the exact local version between staging and publish', () => {
    const steps = stepsForJob(readWorkflow(), PUBLISH_JOB);
    const stagingIndex = indexOfStepNamed(steps, STAGING_STEP_NAME);
    const guardIndex = steps.findIndex((step) => step.id === GUARD_STEP_ID);
    const publishIndex = indexOfStepNamed(steps, PUBLISH_STEP_NAME);

    expect(stagingIndex).toBeGreaterThanOrEqual(0);
    expect(guardIndex).toBeGreaterThan(stagingIndex);
    expect(publishIndex).toBeGreaterThan(guardIndex);

    const guardStep = steps[guardIndex];
    expect(guardStep.name).toBe(GUARD_STEP_NAME);
    expect(guardStep.run ?? '').toContain('npm view chatroom-cli@$LOCAL_VERSION version');
    expect(guardStep.run ?? '').toContain('already_published=true');
    expect(guardStep.run ?? '').toContain('already_published=false');
  });

  it('conditions the publish step on the guard output', () => {
    const publishStep = publishStepOf(readWorkflow());

    expect(publishStep.run ?? '').toContain('npm publish');
    expect(publishStep.if).toBe(`steps.${GUARD_STEP_ID}.outputs.already_published == 'false'`);
  });

  it('does not place the registry re-check after the publish step', () => {
    const steps = stepsForJob(readWorkflow(), PUBLISH_JOB);
    const publishIndex = indexOfStepNamed(steps, PUBLISH_STEP_NAME);
    expect(publishIndex).toBeGreaterThanOrEqual(0);

    const registryReadsAfterPublish = steps
      .slice(publishIndex + 1)
      .some((step) => /npm view\s+chatroom-cli@/.test(step.run ?? ''));
    expect(registryReadsAfterPublish).toBe(false);
  });

  it('serialises pushes to master without cancelling a run in progress', () => {
    expect(readWorkflow().concurrency).toEqual({
      group: 'publish-cli-${{ github.ref }}',
      cancelInProgress: false,
    });
  });
});

describe('publish-cli workflow: tests do not gate publishing', () => {
  it('publishes without waiting for the cli-tests job', () => {
    const workflow = readWorkflow();

    expect(needsList(workflow, PUBLISH_JOB)).toEqual([CHECK_VERSION_JOB]);
  });

  it('runs cli-tests in parallel behind check-version only', () => {
    const workflow = readWorkflow();
    const shouldPublishCondition = `needs.${CHECK_VERSION_JOB}.outputs.should_publish == 'true'`;

    expect(needsList(workflow, CLI_TESTS_JOB)).toEqual([CHECK_VERSION_JOB]);
    expect(workflow.jobs[CLI_TESTS_JOB]?.if).toBe(shouldPublishCondition);
    expect(workflow.jobs[PUBLISH_JOB]?.if).toBe(shouldPublishCondition);
  });

  it('keeps the build in publish and moves the test run to cli-tests', () => {
    const workflow = readWorkflow();
    const publishRuns = stepsForJob(workflow, PUBLISH_JOB).map((step) => step.run ?? '');
    const testRuns = stepsForJob(workflow, CLI_TESTS_JOB).map((step) => step.run ?? '');

    expect(publishRuns).toContain('pnpm turbo run build --filter=chatroom-cli');
    expect(publishRuns.some((run) => run.includes('turbo run test'))).toBe(false);
    expect(testRuns).toContain('pnpm turbo run test --filter=chatroom-cli');
  });
});

describe('publish-cli workflow: registry guard behaviour', () => {
  it('marks the version as already published when npm returns the same version', () => {
    const guardStep = guardStepOf(readWorkflow());

    expect(runGuardStep(guardStep, '1.2.3')).toEqual({ already_published: 'true' });
  });

  it('allows publish when npm returns a different version or the lookup fails', () => {
    const guardStep = guardStepOf(readWorkflow());

    expect(runGuardStep(guardStep, '1.2.2')).toEqual({ already_published: 'false' });
    expect(runGuardStep(guardStep, null)).toEqual({ already_published: 'false' });
  });
});

const EXPECTED_PUBLISH_ARGS = 'publish chatroom-cli-1.2.3.tgz --access public --ignore-scripts';

const STAGED_CONFLICT_STDERR = [
  'npm error code E409',
  'npm error 409 Conflict - PUT https://registry.npmjs.org/chatroom-cli - Cannot publish over previously staged version "1.2.3".',
  '',
].join('\n');

describe('publish-cli workflow: publish behaviour', () => {
  it('treats a previously staged version conflict as success', () => {
    const publishStep = publishStepOf(readWorkflow());

    const result = runPublishStep(publishStep, {
      stdout: '',
      stderr: STAGED_CONFLICT_STDERR,
      status: 1,
    });

    expect(result.status).toBe(0);
    expect(result.npmArgs).toBe(EXPECTED_PUBLISH_ARGS);
    expect(result.stdout).toContain('Cannot publish over previously staged version');
    expect(result.stdout).toContain('treating E409 as success');
  });

  it('fails when npm rejects the publish with another error', () => {
    const publishStep = publishStepOf(readWorkflow());
    const stderr = [
      'npm error code E401',
      'npm error 401 Unauthorized - PUT https://registry.npmjs.org/chatroom-cli',
      '',
    ].join('\n');

    const result = runPublishStep(publishStep, { stdout: '', stderr, status: 1 });

    expect(result.status).toBe(1);
    expect(result.npmArgs).toBe(EXPECTED_PUBLISH_ARGS);
    expect(result.stdout).toContain('401 Unauthorized');
  });

  it('passes the npm exit status through when only the conflict message matches', () => {
    const publishStep = publishStepOf(readWorkflow());
    const stderr = ['npm error Cannot publish over previously staged version "1.2.3"', ''].join(
      '\n'
    );

    const result = runPublishStep(publishStep, { stdout: '', stderr, status: 4 });

    expect(result.status).toBe(4);
    expect(result.npmArgs).toBe(EXPECTED_PUBLISH_ARGS);
  });

  it('fails when only the E409 code matches', () => {
    const publishStep = publishStepOf(readWorkflow());
    const stderr = [
      'npm error code E409',
      'npm error 409 Conflict - PUT https://registry.npmjs.org/chatroom-cli - Cannot publish over existing version',
      '',
    ].join('\n');

    const result = runPublishStep(publishStep, { stdout: '', stderr, status: 1 });

    expect(result.status).toBe(1);
    expect(result.npmArgs).toBe(EXPECTED_PUBLISH_ARGS);
  });

  it('succeeds when npm publishes the tarball without error', () => {
    const publishStep = publishStepOf(readWorkflow());

    const result = runPublishStep(publishStep, {
      stdout: '+ chatroom-cli@1.2.3\n',
      stderr: '',
      status: 0,
    });

    expect(result.status).toBe(0);
    expect(result.npmArgs).toBe(EXPECTED_PUBLISH_ARGS);
  });
});
