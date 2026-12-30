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

/** Reads one checked-in workflow file from this repository. */
function readRepoWorkflowJobs(file: string): WorkflowRecord {
  const parsed: unknown = Bun.YAML.parse(
    readFileSync(join(repoRoot, WORKFLOWS_DIRECTORY_RELATIVE_PATH, file), 'utf8')
  );
  return asRecord(asRecord(parsed)?.jobs) ?? {};
}

/** Returns the normalized `needs` list for one job in one checked-in workflow. */
function repoJobNeeds(file: string, job: string): string[] {
  return normalizeNeeds(asRecord(readRepoWorkflowJobs(file)[job])?.needs);
}

/** Reads one job record from a checked-in workflow, or an empty record. */
function repoJobRecord(file: string, job: string): WorkflowRecord {
  return asRecord(readRepoWorkflowJobs(file)[job]) ?? {};
}

/** Returns the string-valued `env` entries for one job in one checked-in workflow. */
function repoJobEnv(file: string, job: string): Record<string, string> {
  const env = asRecord(repoJobRecord(file, job).env);
  const result: Record<string, string> = {};
  if (!env) {
    return result;
  }
  for (const [name, value] of Object.entries(env)) {
    if (typeof value === 'string') {
      result[name] = value;
    }
  }
  return result;
}

/** Returns the `run` commands of one job's steps, in step order. */
function repoJobStepRuns(file: string, job: string): string[] {
  const steps = repoJobRecord(file, job).steps;
  if (!Array.isArray(steps)) {
    return [];
  }
  const runs: string[] = [];
  for (const step of steps) {
    const run = asRecord(step)?.run;
    if (typeof run === 'string') {
      runs.push(run);
    }
  }
  return runs;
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

  it('keeps the Vercel webapp deploy behind a successful migrate', () => {
    // Ordering is deploy_backend -> migrate -> deploy_webapp, so production
    // never runs a webapp ahead of the backend and migrations it calls.
    expect(repoJobNeeds('deploy-prod.yml', 'deploy_webapp')).toEqual(['migrate']);
  });

  // The exact `needs` lists above also prove that no deploy job needs `tests`:
  // deploy_backend needs nothing, migrate needs only deploy_backend, and
  // deploy_webapp needs only migrate.

  it('passes the three Vercel secrets to the webapp job by their exact names', () => {
    // A typo here surfaces only as a missing-secret failure after the backend
    // deploy and migrations already ran in production, so pin the names here.
    expect(repoJobEnv('deploy-prod.yml', 'deploy_webapp')).toEqual({
      VERCEL_TOKEN: '${{ secrets.VERCEL_TOKEN }}',
      VERCEL_ORG_ID: '${{ secrets.VERCEL_ORG_ID }}',
      VERCEL_PROJECT_ID: '${{ secrets.VERCEL_PROJECT_ID }}',
    });
  });

  it('checks every Vercel secret before any other webapp step runs', () => {
    const [firstRun] = repoJobStepRuns('deploy-prod.yml', 'deploy_webapp');
    expect(firstRun).toContain('for name in VERCEL_TOKEN VERCEL_ORG_ID VERCEL_PROJECT_ID');
    expect(firstRun).toContain('exit 1');
  });

  it('deploys the checked-out tree to Vercel production', () => {
    expect(repoJobStepRuns('deploy-prod.yml', 'deploy_webapp')).toContain('vercel deploy --prod');
  });

  it('does not override the needs chain with an always() condition', () => {
    // An `if: always()` would run the webapp deploy even when migrate was
    // skipped (workflow_dispatch with deploy_backend=false) or failed.
    const jobIf = repoJobRecord('deploy-prod.yml', 'deploy_webapp').if;
    expect(typeof jobIf === 'string' ? jobIf : '').not.toContain('always()');
  });
});
