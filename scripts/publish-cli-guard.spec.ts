import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'bun:test';

const WORKFLOW_PATH = join(process.cwd(), '.github/workflows/publish-cli.yml');

type Step = { name?: string; run?: string; uses?: string };
type Job = { steps?: Step[] };

function readWorkflow() {
  return Bun.YAML.parse(readFileSync(WORKFLOW_PATH, 'utf8')) as {
    jobs?: Record<string, Job>;
    concurrency?: unknown;
  };
}

function publishSteps(): Step[] {
  return readWorkflow().jobs?.publish?.steps ?? [];
}

function npmPublishStepIndex(steps: Step[]): number {
  return steps.findIndex((step) => (step.run ?? '').includes('npm publish'));
}

/** A pre-publish guard must read the exact local version and branch on the result. */
function hasPrePublishRegistryExistenceCheck(steps: Step[]): boolean {
  const publishIndex = npmPublishStepIndex(steps);
  if (publishIndex < 0) return false;
  return steps.slice(0, publishIndex).some((step) => {
    const run = step.run ?? '';
    return /npm view\s+chatroom-cli@/.test(run) && /(if|case|grep|test|exit)/.test(run);
  });
}

function hasGuardAfterPublish(steps: Step[]): boolean {
  const publishIndex = npmPublishStepIndex(steps);
  if (publishIndex < 0) return false;
  return steps
    .slice(publishIndex + 1)
    .some((step) => /npm view\s+chatroom-cli@/.test(step.run ?? ''));
}

describe('publish-cli workflow: guard against an already-published version', () => {
  it('re-checks the registry for the local version before npm publish', () => {
    const steps = publishSteps();
    expect(npmPublishStepIndex(steps)).toBeGreaterThanOrEqual(0);
    expect(hasPrePublishRegistryExistenceCheck(steps)).toBe(true);
  });

  it('does not place the registry re-check after the publish step', () => {
    expect(hasGuardAfterPublish(publishSteps())).toBe(false);
  });

  it('serialises pushes to master so two runs cannot publish the same version', () => {
    expect(readWorkflow().concurrency).toBeDefined();
  });
});
