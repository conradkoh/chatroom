/**
 * DeepSeek Harness (`deepseek-sdk`) visible surfaces.
 *
 * Seeds the daemon capability read models with machines that report `deepseek-sdk`, then
 * proves the direct/agentic-query picker, DeepSeek (SDK) as a selectable main-room harness,
 * the machine harness chip, and the inline start-failure alert. The local AI Gateway app page
 * lives in the daemon local web app, is unchanged, and carries no harness dimension.
 */

import type { Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/downstream.fixture';
import { getConvexUrl } from '../../support/env';
import { dismissSetupChecklistIfShown } from '../../support/setup-checklist';
import { TAG_DOWNSTREAM } from '../../support/tags';
import { readSessionId } from '../../support/wizard-seed';

const WORKING_DIR = '/e2e/deepseek-surfaces';

type SeededHarness = 'deepseek-sdk' | 'cursor-sdk';

interface SeededRoom {
  client: ConvexHttpClient;
  sessionId: SessionId;
  chatroomId: Id<'chatroom_rooms'>;
  machineId: string;
  workspace: Id<'chatroom_workspaces'>;
}

/** Capability row for one reported harness. DeepSeek lists direct and gateway models. */
function harnessCapability(name: SeededHarness) {
  if (name === 'deepseek-sdk') {
    return {
      name: 'deepseek-sdk',
      displayName: 'DeepSeek (SDK)',
      agents: [{ name: 'builder', mode: 'primary' as const }],
      providers: [
        {
          providerID: 'deepseek-official',
          name: 'DeepSeek',
          models: [{ modelID: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash' }],
        },
        {
          providerID: 'chatroom-local-ai-gateway',
          name: 'Chatroom Local AI Gateway',
          models: [
            {
              modelID: 'deepseek-v4.1-flash[thinking=high]',
              name: 'DeepSeek V4.1 Flash [thinking=high]',
            },
          ],
        },
      ],
    };
  }
  return {
    name: 'cursor-sdk',
    displayName: 'Cursor (SDK)',
    agents: [{ name: 'builder', mode: 'primary' as const }],
    providers: [
      {
        providerID: 'cursor',
        name: 'Cursor',
        models: [{ modelID: 'composer-2.5', name: 'Composer 2.5' }],
      },
    ],
  };
}

async function registerMachine(
  client: ConvexHttpClient,
  sessionId: SessionId,
  options: {
    hostname: string;
    idPrefix: string;
    availableHarnesses: SeededHarness[];
    availableModels?: Record<string, string[]>;
  }
): Promise<string> {
  const machineId = `${options.idPrefix}-${crypto.randomUUID()}`;
  await client.mutation(api.machines.register, {
    sessionId,
    machineId,
    hostname: options.hostname,
    os: 'linux',
    availableHarnesses: options.availableHarnesses,
    ...(options.availableModels ? { availableModels: options.availableModels } : {}),
  });
  await client.mutation(api.machines.daemonHeartbeat, { sessionId, machineId });
  return machineId;
}

async function seedRoom(
  page: Page,
  options: {
    hostname: string;
    idPrefix: string;
    availableHarnesses: SeededHarness[];
    /** Model catalog the machine reports for its harnesses. */
    availableModels?: Record<string, string[]>;
    /** Publish workspace capability details for the agentic-query selector. */
    publishCapabilities?: boolean;
    /** Save main-room configs for planner and builder with this harness. */
    configureHarness?: SeededHarness;
  }
): Promise<SeededRoom> {
  const sessionId: SessionId = await readSessionId(page);
  const client = new ConvexHttpClient(getConvexUrl());
  const chatroomId = await client.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'duo@1',
  });
  const machineId = await registerMachine(client, sessionId, {
    hostname: options.hostname,
    idPrefix: options.idPrefix,
    availableHarnesses: options.availableHarnesses,
    ...(options.availableModels ? { availableModels: options.availableModels } : {}),
  });
  const workspace = await client.mutation(api.workspaces.registerWorkspace, {
    sessionId,
    chatroomId,
    machineId,
    workingDir: WORKING_DIR,
    hostname: options.hostname,
    registeredBy: options.hostname,
  });

  if (options.publishCapabilities) {
    await client.mutation(api.daemon.harnessCapabilities.capabilities.publishMachineCapabilities, {
      sessionId,
      machineId,
      workspaces: [
        {
          workspaceId: workspace,
          cwd: WORKING_DIR,
          name: 'deepseek-surfaces',
          harnesses: options.availableHarnesses.map(harnessCapability),
        },
      ],
    });
  }

  if (options.configureHarness) {
    const model =
      options.configureHarness === 'deepseek-sdk'
        ? 'deepseek-official/deepseek-flash'
        : 'cursor/composer-2.5';
    for (const role of ['planner', 'builder']) {
      await client.mutation(api.agents.saveConfig, {
        sessionId,
        chatroomId,
        workspaceId: workspace,
        role,
        machineId,
        agentHarness: options.configureHarness,
        model,
        workingDir: WORKING_DIR,
      });
    }
  }

  return { client, sessionId, chatroomId, machineId, workspace };
}

async function openRoom(page: Page, chatroomId: Id<'chatroom_rooms'>): Promise<void> {
  await page.goto(`/app/chatroom?id=${chatroomId}`);
  await dismissSetupChecklistIfShown(page);
  await expect(page.getByTestId('agent-sidebar')).toBeVisible({ timeout: 15_000 });
}

async function openAgenticConfigModal(page: Page) {
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.press(`${modifier}+Shift+F`);
  const bar = page.getByTestId('agentic-query-config-bar');
  await expect(bar).toBeVisible({ timeout: 15_000 });
  await bar.getByRole('button', { name: 'Configure' }).click();
  const modal = page.getByTestId('agentic-query-config-modal');
  await expect(modal).toBeVisible();
  return modal;
}

test.describe('DeepSeek harness surfaces', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 1440, height: 1000 } });

  test('agentic-query harness picker shows DeepSeek (SDK) with gateway models when reported', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(120_000);
    const seeded = await seedRoom(page, {
      hostname: 'e2e-deepseek-direct',
      idPrefix: 'e2e-deepseek-direct',
      availableHarnesses: ['deepseek-sdk', 'cursor-sdk'],
      publishCapabilities: true,
    });
    await openRoom(page, seeded.chatroomId);

    const modal = await openAgenticConfigModal(page);
    await modal.getByRole('button', { name: 'Select harness' }).click();
    const deepseekOption = page.getByRole('option', { name: 'DeepSeek (SDK)' });
    await expect(deepseekOption).toBeVisible();
    await deepseekOption.click();

    await modal.getByRole('button', { name: 'Select model' }).click();
    await expect(
      page.getByRole('option', { name: /Deepseek V4\.1 Flash \[thinking=high\]/ })
    ).toBeVisible();
    await expect(page.getByText('chatroom-local-ai-gateway').first()).toBeVisible();
  });

  test('agentic-query harness picker omits DeepSeek (SDK) when the daemon does not report it', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(120_000);
    const seeded = await seedRoom(page, {
      hostname: 'e2e-deepseek-absent',
      idPrefix: 'e2e-deepseek-absent',
      availableHarnesses: ['cursor-sdk'],
      publishCapabilities: true,
    });
    await openRoom(page, seeded.chatroomId);

    const modal = await openAgenticConfigModal(page);
    await modal.getByRole('button', { name: 'Select harness' }).click();
    await expect(page.getByRole('option', { name: 'Cursor (SDK)' })).toBeVisible();
    await expect(page.getByRole('option', { name: /DeepSeek \(SDK\)/ })).toHaveCount(0);
  });

  test('main-room agent card lists DeepSeek (SDK) as a selectable harness on a deepseek-sdk-only machine', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(120_000);
    const seeded = await seedRoom(page, {
      hostname: 'e2e-deepseek-only',
      idPrefix: 'e2e-deepseek-only',
      availableHarnesses: ['deepseek-sdk'],
      availableModels: {
        'deepseek-sdk': [
          'deepseek-official/deepseek-flash',
          'chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=high]',
        ],
      },
    });
    await openRoom(page, seeded.chatroomId);

    await page.getByTestId('agent-sidebar-row-planner').click();
    const modal = page.getByTestId('agent-config-modal');
    await expect(modal).toBeVisible({ timeout: 15_000 });
    const trigger = modal.getByRole('button', { name: 'Select Harness' }).first();
    await expect(trigger).toBeVisible();
    await expect(trigger).toBeEnabled();
    await expect(trigger).toHaveText('DeepSeek (SDK)');
    await expect(modal.getByTestId('direct-harness-only-notice')).toHaveCount(0);
    await expect(modal.getByRole('button', { name: 'No harnesses available' })).toHaveCount(0);
    await expect(modal.getByRole('button', { name: 'Select model' })).toHaveText(
      'Deepseek Official / Deepseek Flash'
    );

    await trigger.click();
    const option = page.getByRole('option', { name: 'DeepSeek (SDK)' });
    await expect(option).toBeVisible();
    await expect(option).toBeEnabled();
    await expect(page.getByRole('option', { name: /Direct-harness sessions only/ })).toHaveCount(0);
    await option.click();
    await modal.getByRole('button', { name: 'Close' }).click();

    // Setup wizard: the Agent Team step offers DeepSeek (SDK) for both roles.
    await page.goto('/app?create=true');
    await expect(page.getByRole('heading', { name: 'New Chatroom' })).toBeVisible({
      timeout: 15_000,
    });
    const machineRow = page.getByRole('button', { name: /e2e-deepseek-only/ }).first();
    await expect(machineRow).toBeEnabled({ timeout: 30_000 });
    await machineRow.click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('tab', { name: 'Existing folder' }).click();
    await page.getByLabel('Folder path').fill('/tmp/e2e-deepseek-setup');
    await page.getByRole('button', { name: 'Create chatroom' }).click();
    await expect(page.getByText('/tmp/e2e-deepseek-setup').first()).toBeVisible({
      timeout: 15_000,
    });

    // Setup wizard: the default Trio v2 team has three permanent roles and seven optional roles.
    // The permanent roles default to DeepSeek (SDK); the optional roles stay unconfigured.
    const harnessTriggers = page.getByRole('button', { name: 'Select Harness' });
    await expect(harnessTriggers).toHaveCount(10);
    await expect(harnessTriggers.filter({ hasText: 'DeepSeek (SDK)' })).toHaveCount(3);
    await expect(harnessTriggers.filter({ hasText: 'Harness...' })).toHaveCount(7);
    await expect(page.getByTestId('direct-harness-only-notice')).toHaveCount(0);
    const modelTriggers = page.getByRole('button', { name: 'Select model' });
    await expect(modelTriggers).toHaveCount(3);
    await expect(modelTriggers.first()).toHaveText('Deepseek Official / Deepseek Flash');
    const start = page.getByRole('button', { name: 'Start Agents' });
    await expect(start).toBeEnabled({ timeout: 15_000 });
    await start.click();
    // A blocked start renders the block and stays in the wizard; a successful start opens the room.
    await expect(page).toHaveURL(/\/app\/chatroom\?id=/, { timeout: 15_000 });
    await expect(page.getByTestId('setup-start-block')).toHaveCount(0);
  });

  test('harness picker lists DeepSeek (SDK) as an enabled option beside cursor-sdk', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(120_000);
    const seeded = await seedRoom(page, {
      hostname: 'e2e-deepseek-mixed',
      idPrefix: 'e2e-deepseek-mixed',
      availableHarnesses: ['deepseek-sdk', 'cursor-sdk'],
    });
    await openRoom(page, seeded.chatroomId);

    await page.getByTestId('agent-sidebar-row-planner').click();
    const modal = page.getByTestId('agent-config-modal');
    await expect(modal).toBeVisible({ timeout: 15_000 });
    await expect(modal.getByTestId('direct-harness-only-notice')).toHaveCount(0);

    const trigger = modal.getByRole('button', { name: 'Select Harness' }).first();
    await expect(trigger).toBeEnabled();
    await expect(trigger).toHaveText('DeepSeek (SDK)');
    await trigger.click();

    const cursor = page.getByRole('option', { name: 'Cursor (SDK)' });
    await expect(cursor).toBeVisible();
    await expect(cursor).toBeEnabled();
    const deepseek = page.getByRole('option', { name: 'DeepSeek (SDK)' });
    await expect(deepseek).toBeEnabled();
    await expect(deepseek).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('option', { name: /Direct-harness sessions only/ })).toHaveCount(0);

    await cursor.click();
    await expect(trigger).toHaveText('Cursor (SDK)');

    await trigger.click();
    const deepseekAgain = page.getByRole('option', { name: 'DeepSeek (SDK)' });
    await expect(deepseekAgain).toBeVisible();
    await deepseekAgain.click();
    await expect(trigger).toHaveText('DeepSeek (SDK)');
  });

  test.describe('375 px', () => {
    test.use({ viewport: { width: 375, height: 667 } });

    test('keeps the harness trigger and picker row inside the viewport', async ({
      authenticatedPage: page,
    }) => {
      test.setTimeout(120_000);
      const seeded = await seedRoom(page, {
        hostname: 'e2e-deepseek-narrow',
        idPrefix: 'e2e-deepseek-narrow',
        availableHarnesses: ['deepseek-sdk'],
      });
      await page.goto(`/app/chatroom?id=${seeded.chatroomId}`);
      await dismissSetupChecklistIfShown(page);
      await page.getByRole('button', { name: /^Chatroom: .*\. Open menu$/ }).click();
      await page.getByRole('menuitem', { name: 'Show Agent Sidebar' }).click();
      await expect(page.getByTestId('agent-sidebar')).toBeInViewport({ ratio: 1 });
      await page.getByTestId('agent-sidebar-row-planner').click();

      const modal = page.getByTestId('agent-config-modal');
      await expect(modal).toBeVisible({ timeout: 15_000 });

      const trigger = modal.getByRole('button', { name: 'Select Harness' }).first();
      await expect(trigger).toBeVisible();
      await expect(trigger).toBeEnabled();
      await expect(trigger).toHaveText('DeepSeek (SDK)');
      const triggerBox = await trigger.boundingBox();
      expect(triggerBox).not.toBeNull();
      expect(triggerBox!.y + triggerBox!.height).toBeLessThanOrEqual(667);
      expect(triggerBox!.x + triggerBox!.width).toBeLessThanOrEqual(375);
      await expect(modal.getByTestId('direct-harness-only-notice')).toHaveCount(0);

      const refresh = modal.getByTestId('machine-capabilities-refresh-button');
      const refreshBox = await refresh.boundingBox();
      expect(refreshBox).not.toBeNull();
      expect(refreshBox!.y + refreshBox!.height).toBeLessThanOrEqual(667);

      await trigger.click();
      const row = page.getByRole('option', { name: 'DeepSeek (SDK)' });
      await expect(row).toBeVisible();
      await expect(row).toBeEnabled();
      const rowBox = await row.boundingBox();
      expect(rowBox).not.toBeNull();
      expect(rowBox!.x).toBeGreaterThanOrEqual(0);
      expect(rowBox!.x + rowBox!.width).toBeLessThanOrEqual(375);
    });
  });

  test('machine card renders the deepseek-sdk harness chip', async ({
    authenticatedPage: page,
  }) => {
    const sessionId: SessionId = await readSessionId(page);
    const client = new ConvexHttpClient(getConvexUrl());
    const machineId = await registerMachine(client, sessionId, {
      hostname: 'e2e-deepseek-chip',
      idPrefix: 'e2e-deepseek-chip',
      availableHarnesses: ['deepseek-sdk', 'cursor-sdk'],
    });

    await page.goto('/app/machines');
    const card = page.locator(`[data-testid="machine-card"][data-machine-id="${machineId}"]`);
    await expect(card.getByTestId('machine-status')).toHaveText('Online', { timeout: 15_000 });
    const chips = card.getByTestId('machine-harness-chips');
    await expect(chips).toContainText('deepseek-sdk');
    await expect(chips).toContainText('cursor-sdk');
  });

  test('main-room agent start failure shows the inline alert', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(120_000);
    const seeded = await seedRoom(page, {
      hostname: 'e2e-deepseek-refusal',
      idPrefix: 'e2e-deepseek-refusal',
      availableHarnesses: ['deepseek-sdk', 'cursor-sdk'],
      configureHarness: 'deepseek-sdk',
    });

    await seeded.client.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: seeded.sessionId,
      machineId: seeded.machineId,
      fact: {
        kind: 'status',
        chatroomId: seeded.chatroomId,
        role: 'builder',
        status: 'error',
        errorSource: 'configuration',
        errorCode: 'agent.startFailed',
        errorMessage:
          'Agent start failed: Failed to spawn agent: Unsupported DeepSeek provider "cursor". Use deepseek-official or chatroom-local-ai-gateway.',
        revisionKey: 'deepseek-start-failure-1',
        emittedAt: Date.now(),
      },
    });

    await openRoom(page, seeded.chatroomId);
    await page.getByTestId('agent-sidebar-row-builder').click();
    const modal = page.getByTestId('agent-config-modal');
    await expect(modal).toBeVisible({ timeout: 15_000 });

    const alert = modal.getByTestId('agent-status-error');
    await expect(alert).toBeVisible();
    await expect(alert).toHaveAttribute('role', 'alert');
    await expect(alert).toContainText('Failed to spawn agent:');
    await expect(modal.getByText('OFFLINE (ERROR)')).toBeVisible();
  });
});
