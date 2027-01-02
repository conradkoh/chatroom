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

/** Reads one whole checked-in workflow file from this repository. */
function readRepoWorkflow(file: string): WorkflowRecord {
  const parsed: unknown = Bun.YAML.parse(
    readFileSync(join(repoRoot, WORKFLOWS_DIRECTORY_RELATIVE_PATH, file), 'utf8')
  );
  return asRecord(parsed) ?? {};
}

/** Reads the `jobs` record of one checked-in workflow file from this repository. */
function readRepoWorkflowJobs(file: string): WorkflowRecord {
  return asRecord(readRepoWorkflow(file).jobs) ?? {};
}

/** Returns the normalized `needs` list for one job in one checked-in workflow. */
function repoJobNeeds(file: string, job: string): string[] {
  return normalizeNeeds(asRecord(readRepoWorkflowJobs(file)[job])?.needs);
}

/** Reads one job record from a checked-in workflow, or an empty record. */
function repoJobRecord(file: string, job: string): WorkflowRecord {
  return asRecord(readRepoWorkflowJobs(file)[job]) ?? {};
}

/** Returns the step records of one job in one checked-in workflow, in step order. */
function repoJobSteps(file: string, job: string): WorkflowRecord[] {
  const steps = repoJobRecord(file, job).steps;
  if (!Array.isArray(steps)) {
    return [];
  }
  return steps.flatMap((step) => {
    const record = asRecord(step);
    return record ? [record] : [];
  });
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

/** Returns the `uses` actions of one job's steps, in step order. */
function repoJobStepUses(file: string, job: string): string[] {
  const uses: string[] = [];
  for (const step of repoJobSteps(file, job)) {
    if (typeof step.uses === 'string') {
      uses.push(step.uses);
    }
  }
  return uses;
}

/** Returns the `run` commands of one job's steps, in step order. */
function repoJobStepRuns(file: string, job: string): string[] {
  const runs: string[] = [];
  for (const step of repoJobSteps(file, job)) {
    if (typeof step.run === 'string') {
      runs.push(step.run);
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

  it('builds the webapp in parallel without waiting for any job', () => {
    // build_frontend has no `needs`, so it never waits on tests or any other job.
    expect(repoJobNeeds('deploy-prod.yml', 'build_frontend')).toEqual([]);
    expect(Object.keys(readRepoWorkflowJobs('deploy-prod.yml'))).not.toContain('deploy_webapp');
  });

  it('deploys the webapp only after build_frontend, deploy_backend, and migrate', () => {
    // deploy_frontend needs all three. The always() condition below decides
    // from their results whether the deploy may run.
    expect(repoJobNeeds('deploy-prod.yml', 'deploy_frontend')).toEqual([
      'deploy_backend',
      'migrate',
      'build_frontend',
    ]);
  });

  // The exact `needs` lists above also prove that no deploy or build job needs
  // `tests`: deploy_backend needs nothing, migrate needs only deploy_backend,
  // build_frontend needs nothing, and deploy_frontend needs only the three
  // jobs above.

  it('deploys after a successful migrate, or after migrate and deploy_backend were both skipped', () => {
    // Truth table for the deploy_frontend `if`:
    // - push or deploy_backend=true, migrate success ....... deploy runs
    // - deploy_backend=false (both skipped by operator) ... deploy runs
    // - deploy_backend failed (migrate skipped) ........... deploy blocked
    // - migrate failed .................................... deploy blocked
    // - build_frontend not successful ..................... deploy blocked
    const jobIf = repoJobRecord('deploy-prod.yml', 'deploy_frontend').if;
    const normalized = (typeof jobIf === 'string' ? jobIf : '').replace(/\s+/g, ' ').trim();
    expect(normalized).toBe(
      "${{ always() && needs.build_frontend.result == 'success' && " +
        "( needs.migrate.result == 'success' || " +
        "(needs.deploy_backend.result == 'skipped' && needs.migrate.result == 'skipped') ) }}"
    );
  });

  it('passes non-sensitive Vercel values from vars and only the token from secrets to the build job', () => {
    // A typo here surfaces only as a missing-configuration failure in CI, so
    // pin the exact names and sources.
    expect(repoJobEnv('deploy-prod.yml', 'build_frontend')).toEqual({
      VERCEL_ORG_ID: '${{ vars.VERCEL_TEAM_ID }}',
      VERCEL_PROJECT_ID: '${{ vars.VERCEL_PROJECT_ID }}',
      VERCEL_TOKEN: '${{ secrets.VERCEL_TOKEN }}',
      NEXT_PUBLIC_CONVEX_URL: '${{ vars.NEXT_PUBLIC_CONVEX_URL }}',
      VERCEL_USER_EMAIL: '${{ vars.VERCEL_USER_EMAIL }}',
    });
  });

  it('passes non-sensitive Vercel values from vars and only the token from secrets to the deploy job', () => {
    expect(repoJobEnv('deploy-prod.yml', 'deploy_frontend')).toEqual({
      VERCEL_ORG_ID: '${{ vars.VERCEL_TEAM_ID }}',
      VERCEL_PROJECT_ID: '${{ vars.VERCEL_PROJECT_ID }}',
      VERCEL_TOKEN: '${{ secrets.VERCEL_TOKEN }}',
      VERCEL_USER_EMAIL: '${{ vars.VERCEL_USER_EMAIL }}',
    });
  });

  it('configures the Vercel project to use the workflow Node major in the active build job', () => {
    // scripts/workflow-node-versions.spec.ts also scans commented lines, so it
    // cannot tell an active configure step from a commented one. Origin keeps
    // the build job live, so pin the active run here.
    const runs = repoJobStepRuns('deploy-prod.yml', 'build_frontend');
    const configureRun = runs.find((run) => run.includes('apps/webapp/.vercel/project.json'));
    expect(configureRun).toContain('nodeVersion: "26.x"');
  });

  it('checks every frontend configuration value before any build step runs', () => {
    const [firstRun] = repoJobStepRuns('deploy-prod.yml', 'build_frontend');
    expect(firstRun).toContain('missing+=(VERCEL_TEAM_ID)');
    expect(firstRun).toContain('missing+=(VERCEL_PROJECT_ID)');
    expect(firstRun).toContain('missing+=(VERCEL_TOKEN)');
    expect(firstRun).toContain('missing+=(NEXT_PUBLIC_CONVEX_URL)');
    expect(firstRun).toContain('missing+=(VERCEL_USER_EMAIL)');
    expect(firstRun).toContain('exit 1');
  });

  it('builds prebuilt Vercel artifacts and uploads them for the deploy job', () => {
    const runs = repoJobStepRuns('deploy-prod.yml', 'build_frontend');
    const buildRun = runs.find((run) => run.includes('vercel build --prod'));
    expect(buildRun).toBeDefined();
    // No --output override, in either form: the CLI default writes
    // apps/webapp/.vercel/output, which is where `vercel deploy --prebuilt`
    // looks (project root directory). Pin the tar step, not any run:
    // 'apps/webapp/.vercel/output' contains '.vercel/output' as a substring.
    const buildTokens = (buildRun ?? '').split(/\s+/);
    expect(buildTokens.some((token) => token.startsWith('--output'))).toBe(false);
    const packageRun = runs.find((run) => run.includes('vercel-prebuilt.tgz'));
    expect(packageRun).toBeDefined();
    const packageTokens = (packageRun ?? '').split(/\s+/);
    expect(packageTokens).toContain('apps/webapp/.vercel/output');
    expect(packageTokens).not.toContain('.vercel/output');
    // The .next tree must stay in the tar: prebuilt function configs
    // reference server files under it, and the deploy job reads them
    // from disk. Only .next/cache is excluded.
    expect(packageTokens).toContain('apps/webapp/.next');
    expect(runs.some((run) => run.includes('vercel-prebuilt.tgz'))).toBe(true);
    expect(repoJobStepUses('deploy-prod.yml', 'build_frontend')).toContain(
      'actions/upload-artifact@v4'
    );
  });

  it('downloads the prebuilt artifacts and deploys them to Vercel production', () => {
    expect(repoJobStepUses('deploy-prod.yml', 'deploy_frontend')).toContain(
      'actions/download-artifact@v4'
    );
    const runs = repoJobStepRuns('deploy-prod.yml', 'deploy_frontend');
    expect(runs.some((run) => run.includes('tar -xzf vercel-prebuilt.tgz'))).toBe(true);
    expect(runs.some((run) => run.includes('vercel deploy --prebuilt --prod'))).toBe(true);
    // The old server-side deploy is gone: no plain `vercel deploy --prod` run.
    expect(runs.some((run) => run.includes('vercel deploy --prod'))).toBe(false);
  });

  it('keeps whole-run concurrency serial so a backend deploy or migration is never cancelled mid-run', () => {
    // cancel-in-progress stays false on purpose. Migrations run on the
    // Convex server after `migrations:runAll` starts them, so cancelling
    // the runner would not stop a migration that is already running. A
    // newer run could then deploy new backend code and start a second
    // migration series while the first is still in progress; the
    // migration runner no-ops a series that overlaps an in-progress
    // migration, so newer migrations could stay unstarted while the
    // migrate job waits for them. The deploy_frontend supersede guard
    // below prevents wasted uploads without that overlap.
    const concurrency = asRecord(readRepoWorkflow('deploy-prod.yml').concurrency);
    expect(concurrency?.group).toBe('production-deployment');
    expect(concurrency?.['cancel-in-progress']).toBe(false);
  });

  it('skips the frontend upload when a newer push superseded this run', () => {
    const steps = repoJobSteps('deploy-prod.yml', 'deploy_frontend');
    const guardIndex = steps.findIndex((step) => step.id === 'supersede');
    expect(guardIndex).toBeGreaterThanOrEqual(0);
    const guard = steps[guardIndex] ?? {};
    // Only push runs are superseded. A manual workflow_dispatch always
    // deploys, even when its ref is no longer the tip of master.
    expect(String(guard.if ?? '')).toContain("github.event_name == 'push'");
    // Runner context reaches the shell through env only: the run script
    // must not embed ${{ ... }} expressions directly.
    expect(asRecord(guard.env)).toEqual({
      GH_TOKEN: '${{ github.token }}',
      RUN_REPOSITORY: '${{ github.repository }}',
      RUN_SHA: '${{ github.sha }}',
    });
    const guardRun = typeof guard.run === 'string' ? guard.run : '';
    expect(guardRun).not.toContain('${{');
    expect(guardRun).toContain('commits/master');
    expect(guardRun).toContain('RUN_SHA');
    // An empty latest SHA is an unreadable API response, not proof of
    // supersession: the guard must fail visibly instead of skipping
    // the deploy while reporting success.
    expect(guardRun).toContain('-z "${latest_sha}"');
    expect(guardRun).toContain('exit 1');
    // Pin both outputs and the output file: the deploy step below reads
    // `superseded` from GITHUB_OUTPUT, so writing it anywhere else, or
    // writing only the `true` branch, would silently change the guard.
    expect(guardRun).toContain('superseded=true');
    expect(guardRun).toContain('superseded=false');
    expect(guardRun).toContain('GITHUB_OUTPUT');

    const deployIndex = steps.findIndex(
      (step) => typeof step.run === 'string' && step.run.includes('vercel deploy --prebuilt --prod')
    );
    // The guard must sit immediately before the deploy step. Any step
    // inserted between them widens the race window in which a newer
    // push can land after the check but before the upload starts.
    expect(deployIndex).toBe(guardIndex + 1);
    expect(String(steps[deployIndex]?.if ?? '')).toContain(
      "steps.supersede.outputs.superseded != 'true'"
    );
  });

  it('uploads the deploy as one tgz archive to stay under the upload request cap', () => {
    // This spec pins only the active deploy_frontend job. The commented
    // upstream jobs are out of scope here; their wiring is not executed.
    const runs = repoJobStepRuns('deploy-prod.yml', 'deploy_frontend');
    const deployRun = runs.find((run) => run.includes('vercel deploy --prebuilt --prod'));
    expect(deployRun).toBeDefined();
    const tokens = (deployRun ?? '').split(/\s+/);
    expect(tokens).toContain('--archive=tgz');
  });

  it('rewrites the latest commit author email for Vercel before deploying', () => {
    // Preserved from upstream's deploy_frontend. The build job already fails
    // fast when VERCEL_USER_EMAIL is missing, so the rewrite never runs empty.
    const runs = repoJobStepRuns('deploy-prod.yml', 'deploy_frontend');
    expect(runs.some((run) => run.includes('git commit --amend'))).toBe(true);
    expect(runs.some((run) => run.includes('VERCEL_USER_EMAIL'))).toBe(true);
  });
});
