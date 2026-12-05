import { describe, expect, test } from 'vitest';

import { getBuilderHandbackTemplate } from './builder-handback-handoff-templates';
import type { HandoffTemplateQuery } from '../cli/handoff-templates/contracts';
import { VERIFICATION_KINDS } from '../utils/verification-kinds';

const QUERY: HandoffTemplateQuery = {
  fromRole: 'builder',
  toRole: 'specifier',
  teamId: 'trio',
  chatroomId: 'test-chatroom-id',
  role: 'builder',
};

describe('getBuilderHandbackTemplate', () => {
  const body = getBuilderHandbackTemplate(QUERY);

  test('publishes the report and keeps the short body concise', () => {
    expect(body).toContain('--kind note');
    expect(body).toContain('# Delivery report: ');
    expect(body).toContain('## Document ids');
    expect(body).toContain('The handoff body —');
    const shortBody = body.slice(body.indexOf('The handoff body —'));
    expect(shortBody).not.toContain('## Proof of Completion');
    expect(shortBody).not.toContain('## Timing report');
    expect(shortBody).not.toContain('## Code Change Verification');
    expect(body.indexOf('## Coding standards audit')).toBeGreaterThan(
      body.indexOf('The handoff body —')
    );
  });

  test('drops the blanket run-tests attestation', () => {
    expect(body).not.toContain('I confirm that I have run typecheck and tests for the project');
    expect(body).toContain('the lightweight checks (typecheck and lint) ran');
    expect(body).toContain('marked `required` ran');
  });

  test('records each verification kind with ran, not run, or not applicable', () => {
    for (const kind of VERIFICATION_KINDS) {
      expect(body).toContain(`- \`${kind.label}\` —`);
    }
    expect(body).toContain('not applicable: the brief');
  });

  test('timing report lists a row for every shared verification kind', () => {
    for (const kind of VERIFICATION_KINDS) {
      expect(body).toContain(`| ${kind.timingLabel} |`);
    }
  });

  test('typecheck and lint are always run, never recorded as not run', () => {
    expect(body).toContain('record their command and result only');

    for (const label of ['typecheck', 'lint']) {
      const resultLine = body.split('\n').find((line) => line.includes(`- \`${label}\` —`));
      expect(resultLine).toBeDefined();
      expect(resultLine).not.toContain('not run');
    }

    for (const label of ['Typecheck', 'Lint']) {
      const timingRow = body.split('\n').find((line) => line.startsWith(`| ${label} |`));
      expect(timingRow).toBeDefined();
      expect(timingRow).not.toContain('not run');
    }
  });

  test('timing report sits between code change verification and blockers, with every activity row and a total', () => {
    expect(body.indexOf('## Code Change Verification')).toBeLessThan(
      body.indexOf('## Timing report')
    );
    expect(body.indexOf('## Timing report')).toBeLessThan(
      body.indexOf('## Blockers / questions\n')
    );
    for (const row of [
      'Brief reading',
      'Implementation (code and tests written)',
      'Typecheck',
      'Lint',
      'Unit tests',
      'Integration tests',
      'E2E',
      'Commits',
      'Push and PR',
      'Other activity:',
      'Total',
    ]) {
      expect(body).toContain(`| ${row}`);
    }
    expect(body).toContain('`not run`');
    expect(body).toContain('`not applicable`');
  });

  test('timing report is a Duration table ordered by duration descending', () => {
    expect(body).toContain('| Activity | Duration |');
    expect(body).toContain('|---|---|');
    expect(body).toContain('sort the rows that have a duration by duration, descending');
    expect(body).toContain('Slowest activity and why:');
    expect(body.indexOf('| Activity | Duration |')).toBeGreaterThan(
      body.indexOf('## Timing report')
    );
  });

  test('anomalies section is required, sits after the timing report, and before blockers', () => {
    expect(body).toContain('## Anomalies');
    expect(body.indexOf('## Timing report')).toBeLessThan(body.indexOf('## Anomalies'));
    expect(body.indexOf('## Anomalies')).toBeLessThan(body.indexOf('## Blockers / questions\n'));
  });

  test('anomalies section says Not Applicable. when there are none', () => {
    const section = body.slice(
      body.indexOf('## Anomalies'),
      body.indexOf('## Blockers / questions\n')
    );
    expect(section).toContain('write exactly "Not Applicable." with no explanation');
    expect(section).toContain('Do not omit this section');
  });

  test('anomalies section asks for evidence and a proposed fix', () => {
    const section = body.slice(
      body.indexOf('## Anomalies'),
      body.indexOf('## Blockers / questions\n')
    );
    expect(section).toContain('observed evidence');
    expect(section).toContain('flaky or retried test');
    expect(section).toContain('proposed fix');
  });
});
