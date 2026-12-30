import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'bun:test';

const WORKFLOWS_DIRECTORY_RELATIVE_PATH = '.github/workflows';
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

type WorkflowRecord = { [key: string]: unknown };
type MissingNeeds = { job: string; missing: string[] };
type WorkflowNeedsError = MissingNeeds & { file: string };

function asRecord(value: unknown): WorkflowRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as WorkflowRecord)
    : null;
}

/** GitHub Actions accepts `needs` as a single job name or a list of job names. */
function normalizeNeeds(needs: unknown): string[] {
  if (typeof needs === 'string') {
    return [needs];
  }

  if (Array.isArray(needs)) {
    return needs.filter((entry): entry is string => typeof entry === 'string');
  }

  return [];
}

/**
 * Returns every `needs` reference that names a job the workflow does not define.
 *
 * GitHub validates the whole workflow file up front and rejects it outright when a
 * `needs` key points at a non-existent job, so this list must stay empty for the
 * workflow to run at all.
 */
function findMissingNeeds(workflow: unknown): MissingNeeds[] {
  const jobs = asRecord(asRecord(workflow)?.jobs);
  if (!jobs) {
    return [];
  }

  const jobNames = new Set(Object.keys(jobs));
  const errors: MissingNeeds[] = [];

  for (const [job, definition] of Object.entries(jobs)) {
    const missing = normalizeNeeds(asRecord(definition)?.needs).filter(
      (dependency) => !jobNames.has(dependency)
    );
    if (missing.length > 0) {
      errors.push({ job, missing });
    }
  }

  return errors;
}

/**
 * Parses every workflow YAML file under the repo's workflow directory and returns
 * each `needs` reference that cannot be resolved to a job in the same file.
 */
function findWorkflowNeedsErrors(root: string): WorkflowNeedsError[] {
  const directory = join(root, WORKFLOWS_DIRECTORY_RELATIVE_PATH);
  const errors: WorkflowNeedsError[] = [];

  for (const file of readdirSync(directory).sort()) {
    if (!file.endsWith('.yml') && !file.endsWith('.yaml')) {
      continue;
    }

    const workflow = Bun.YAML.parse(readFileSync(join(directory, file), 'utf8'));
    for (const { job, missing } of findMissingNeeds(workflow)) {
      errors.push({ file, job, missing });
    }
  }

  return errors;
}

/** Reads one checked-in workflow file from this repository as a record. */
function readRepoWorkflow(file: string): WorkflowRecord {
  const parsed: unknown = Bun.YAML.parse(
    readFileSync(join(repoRoot, WORKFLOWS_DIRECTORY_RELATIVE_PATH, file), 'utf8')
  );
  return asRecord(parsed) ?? {};
}

/** Reads the jobs map of one checked-in workflow file from this repository. */
function readRepoWorkflowJobs(file: string): WorkflowRecord {
  return asRecord(readRepoWorkflow(file).jobs) ?? {};
}

/** Returns one job definition from a checked-in workflow file. */
function repoJobDefinition(file: string, job: string): WorkflowRecord {
  return asRecord(readRepoWorkflowJobs(file)[job]) ?? {};
}

/** Returns the normalized `needs` list for one job in one checked-in workflow. */
function repoJobNeeds(file: string, job: string): string[] {
  return normalizeNeeds(asRecord(readRepoWorkflowJobs(file)[job])?.needs);
}

describe('normalizeNeeds', () => {
  it('accepts both the string and list forms GitHub allows', () => {
    expect(normalizeNeeds('tests')).toEqual(['tests']);
    expect(normalizeNeeds(['tests', 'deploy_backend'])).toEqual(['tests', 'deploy_backend']);
  });

  it('ignores absent or non-string values', () => {
    expect(normalizeNeeds(undefined)).toEqual([]);
    expect(normalizeNeeds({ job: 'tests' })).toEqual([]);
    expect(normalizeNeeds(['tests', 7])).toEqual(['tests']);
  });
});

describe('findMissingNeeds', () => {
  it('reports a needs reference that points at a renamed job', () => {
    // The pre-fix deploy-prod.yml shape: `migrate` still needed the old `deploy` name.
    const workflow = {
      jobs: {
        tests: {},
        deploy_backend: { needs: 'tests' },
        migrate: { needs: 'deploy' },
      },
    };

    expect(findMissingNeeds(workflow)).toEqual([{ job: 'migrate', missing: ['deploy'] }]);
  });

  it('accepts string and list needs that resolve to defined jobs', () => {
    const workflow = {
      jobs: {
        tests: {},
        deploy_backend: { needs: ['tests'] },
        migrate: { needs: 'deploy_backend' },
      },
    };

    expect(findMissingNeeds(workflow)).toEqual([]);
  });

  it('returns nothing when a workflow has no jobs', () => {
    expect(findMissingNeeds({ on: 'push' })).toEqual([]);
  });
});

describe('findWorkflowNeedsErrors', () => {
  it('reads workflows from a repo root and flags unresolvable needs', () => {
    const root = mkdtempSync(join(tmpdir(), 'workflow-needs-'));
    try {
      const directory = join(root, WORKFLOWS_DIRECTORY_RELATIVE_PATH);
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'broken.yml'), 'jobs:\n  migrate:\n    needs: deploy\n');

      expect(findWorkflowNeedsErrors(root)).toEqual([
        { file: 'broken.yml', job: 'migrate', missing: ['deploy'] },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('every needs reference in this repository resolves to a defined job', () => {
    expect(findWorkflowNeedsErrors(repoRoot)).toEqual([]);
  });
});

describe('deploy-prod workflow wiring', () => {
  it('keeps the tests job in the same run as the deployment', () => {
    expect(Object.keys(readRepoWorkflowJobs('deploy-prod.yml'))).toContain('tests');
  });

  it('runs deploy_backend without waiting for any job', () => {
    expect(repoJobNeeds('deploy-prod.yml', 'deploy_backend')).toEqual([]);
  });

  it('keeps migrate behind a successful deploy_backend', () => {
    expect(repoJobNeeds('deploy-prod.yml', 'migrate')).toEqual(['deploy_backend']);
  });

  it('never makes any job wait for the tests job', () => {
    for (const job of Object.keys(readRepoWorkflowJobs('deploy-prod.yml'))) {
      expect(repoJobNeeds('deploy-prod.yml', job)).not.toContain('tests');
    }
  });

  it('builds the frontend in parallel, without waiting for any job', () => {
    expect(repoJobNeeds('deploy-prod.yml', 'build_frontend')).toEqual([]);
  });

  it('deploys the frontend only after the backend, the build, and migrations', () => {
    expect(repoJobNeeds('deploy-prod.yml', 'deploy_frontend')).toEqual([
      'deploy_backend',
      'build_frontend',
      'migrate',
    ]);
  });

  it('defaults both workflow_dispatch deploy inputs to true', () => {
    const inputs =
      asRecord(asRecord(readRepoWorkflow('deploy-prod.yml').on)?.workflow_dispatch)?.inputs ?? {};

    expect(asRecord(inputs.deploy_backend)?.default).toBe(true);
    expect(asRecord(inputs.deploy_frontend)?.default).toBe(true);
  });

  it('skips the frontend build when a dispatch sets deploy_frontend to false', () => {
    expect(repoJobDefinition('deploy-prod.yml', 'build_frontend').if).toBe(
      "github.event_name != 'workflow_dispatch' || inputs.deploy_frontend"
    );
  });

  it('deploys the frontend only on a successful build and a settled backend sequence', () => {
    const condition = String(repoJobDefinition('deploy-prod.yml', 'deploy_frontend').if ?? '');

    expect(condition).toContain("needs.build_frontend.result == 'success'");
    expect(condition).toContain("needs.deploy_backend.result == 'skipped'");
    expect(condition).toContain("needs.migrate.result == 'success'");
    expect(condition).toContain("needs.migrate.result == 'skipped'");
  });

  it('names every required frontend configuration entry in the build fail-fast check', () => {
    const buildFrontend = repoJobDefinition('deploy-prod.yml', 'build_frontend');
    const steps = Array.isArray(buildFrontend.steps) ? buildFrontend.steps : [];
    const stepRuns = steps
      .map((step) => asRecord(step)?.run)
      .filter((run): run is string => typeof run === 'string')
      .join('\n');

    for (const name of [
      'VERCEL_TEAM_ID',
      'VERCEL_PROJECT_ID',
      'VERCEL_TOKEN',
      'NEXT_PUBLIC_CONVEX_URL',
      'VERCEL_USER_EMAIL',
    ]) {
      expect(stepRuns).toContain(name);
    }

    const env = asRecord(buildFrontend.env) ?? {};
    expect(env.VERCEL_ORG_ID).toBe('${{ vars.VERCEL_TEAM_ID }}');
    expect(env.NEXT_PUBLIC_CONVEX_URL).toBe('${{ vars.NEXT_PUBLIC_CONVEX_URL }}');
  });
});
