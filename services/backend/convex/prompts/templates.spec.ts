/**
 * prompts.templates.getCliTemplate — integration tests
 *
 * Real convex-test backend, public query only. Each case asserts the wire
 * response equals the existing renderer's text, so the runtime path can never
 * drift from the bundled fallback. Pair errors become printable `invalid`
 * results, and an unknown document kind becomes `none`.
 */

import { describe, expect, test } from 'vitest';

import { viewDocumentTemplate } from '../../prompts/cli/document/view-template';
import { getNextTaskGuidance, getNextTaskReminder } from '../../prompts/cli/get-next-task/reminder';
import { viewGroundingTemplate } from '../../prompts/cli/grounding/view-template';
import { viewHandoffTemplate } from '../../prompts/cli/handoff/view-template';
import { listHandoffTemplatesCommand } from '../../prompts/cli/handoff-templates/list-templates';
import {
  unknownTeamMessage,
  unrenderablePairMessage,
} from '../../prompts/cli/handoff-templates/pair';
import { getInitSection6Template } from '../../prompts/cli/init/section6-template';
import { viewPlanTemplate } from '../../prompts/cli/plan/view-template';
import { t } from '../../test.setup';
import { api } from '../_generated/api';

const UNKNOWN_TEAM_CODE = 'UNKNOWN_TEAM';

describe('prompts.templates.getCliTemplate', () => {
  test('renders handoff.view-template with the direct renderer text', async () => {
    const result = await t.query(api.prompts.templates.getCliTemplate, {
      id: 'handoff.view-template',
      from: 'planner',
      to: 'builder',
      teamId: 'duo',
    });

    expect(result).toEqual({
      contractVersion: 1,
      status: 'ok',
      text: viewHandoffTemplate({
        from: 'planner',
        to: 'builder',
        teamId: 'duo',
        nativeIntegration: true,
      }),
    });
  });

  test('renders handoff.list-templates with the direct renderer text', async () => {
    const result = await t.query(api.prompts.templates.getCliTemplate, {
      id: 'handoff.list-templates',
      from: 'planner',
      to: 'builder',
      teamId: 'duo',
    });

    expect(result).toEqual({
      contractVersion: 1,
      status: 'ok',
      text: listHandoffTemplatesCommand({ from: 'planner', to: 'builder', teamId: 'duo' }),
    });
  });

  test('renders document.view-template with the direct renderer text', async () => {
    const result = await t.query(api.prompts.templates.getCliTemplate, {
      id: 'document.view-template',
      kind: 'prd',
    });

    expect(result).toEqual({
      contractVersion: 1,
      status: 'ok',
      text: viewDocumentTemplate('prd')?.text,
    });
  });

  test('renders plan.view-template with the direct renderer text', async () => {
    const result = await t.query(api.prompts.templates.getCliTemplate, {
      id: 'plan.view-template',
    });

    expect(result).toEqual({
      contractVersion: 1,
      status: 'ok',
      text: viewPlanTemplate({ nativeIntegration: true }),
    });
  });

  test('renders grounding.view-template with the direct renderer text', async () => {
    const result = await t.query(api.prompts.templates.getCliTemplate, {
      id: 'grounding.view-template',
    });

    expect(result).toEqual({
      contractVersion: 1,
      status: 'ok',
      text: viewGroundingTemplate(),
    });
  });

  test('renders init.integration-section with the canonical text', async () => {
    const result = await t.query(api.prompts.templates.getCliTemplate, {
      id: 'init.integration-section',
    });

    expect(result).toEqual({
      contractVersion: 1,
      status: 'ok',
      text: getInitSection6Template(),
    });
  });

  test('renders get-next-task.guidance with the direct renderer text', async () => {
    const result = await t.query(api.prompts.templates.getCliTemplate, {
      id: 'get-next-task.guidance',
    });

    expect(result).toEqual({
      contractVersion: 1,
      status: 'ok',
      text: getNextTaskGuidance(),
    });
  });

  test('renders get-next-task.reminder with the direct renderer text', async () => {
    const result = await t.query(api.prompts.templates.getCliTemplate, {
      id: 'get-next-task.reminder',
    });

    expect(result).toEqual({
      contractVersion: 1,
      status: 'ok',
      text: getNextTaskReminder(),
    });
  });

  test('maps an unknown team to invalid with the canonical message', async () => {
    const result = await t.query(api.prompts.templates.getCliTemplate, {
      id: 'handoff.view-template',
      from: 'planner',
      to: 'builder',
      teamId: 'tri',
    });

    expect(result).toEqual({
      contractVersion: 1,
      status: 'invalid',
      code: UNKNOWN_TEAM_CODE,
      message: unknownTeamMessage('tri'),
    });
  });

  test('returns ok with the free-form notice for a pair with no template', async () => {
    const result = await t.query(api.prompts.templates.getCliTemplate, {
      id: 'handoff.view-template',
      from: 'refine',
      to: 'coordinator',
      teamId: 'trio-v2',
    });

    expect(result).toEqual({
      contractVersion: 1,
      status: 'ok',
      text: unrenderablePairMessage({
        teamId: 'trio-v2',
        fromRole: 'refine',
        toRole: 'coordinator',
      }),
    });
  });

  test('returns none for an unknown document kind', async () => {
    const result = await t.query(api.prompts.templates.getCliTemplate, {
      id: 'document.view-template',
      kind: 'widget',
    });

    expect(result).toEqual({ contractVersion: 1, status: 'none' });
  });

  test('rejects an id outside CLI_TEMPLATE_IDS at argument validation', async () => {
    await expect(
      t.query(api.prompts.templates.getCliTemplate, { id: 'not.a.template' } as never)
    ).rejects.toThrow();
  });
});
