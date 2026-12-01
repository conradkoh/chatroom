/**
 * Codex model refresh — authenticated real-app regression (@downstream).
 *
 * Drives the existing UI refresh control, stands in for the remote daemon at the
 * existing machine-command/capabilities boundary, and verifies that a model the
 * server catalog does not know reaches the existing Codex picker, survives a
 * reload, and that an unchanged refresh leaves the list and selection intact.
 *
 * No inference, Codex login or child discovery runs here: the daemon stand-in
 * publishes the runtime result through the real public Convex APIs.
 */

import type { Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/auth.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM } from '../../support/tags';
import { readSessionId, seedConnectedMachine } from '../../support/wizard-seed';

const CLAUDE_MODELS = ['anthropic/claude-sonnet-4-6', 'anthropic/claude-sonnet-4-6[effort=high]'];
/** Present in the frozen server fallback, absent from the runtime result below. */
const OLD_CODEX_MODELS = ['openai/gpt-5.4-mini', 'openai/gpt-5.4-mini[reasoning=high]'];
/** Literal future id: not in the server catalog. */
const FUTURE_CODEX_MODELS = [
  'openai/future-codex',
  'openai/future-codex[reasoning=low]',
  'openai/future-codex[reasoning=high]',
];
const ISOLATED_MACHINE_MODELS = {
  'codex-sdk': ['openai/isolated-codex'],
  'claude-sdk': CLAUDE_MODELS,
};

const WORKING_DIR = '/tmp/e2e-codex-refresh';

interface ClaimedRefreshCommand {
  commandId: Id<'chatroom_machineCommandInbox'>;
  type: string;
  batchId: Id<'chatroom_capabilities_refresh_batches'>;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function dismissSetupWorkspace(page: Page): Promise<void> {
  // The room opens its setup checklist as a modal. Its heading differs by team
  // ("Agent Team" / "Setup Workspace"), so wait for the dashboard and close any
  // setup dialog that is open rather than matching one heading.
  await expect(page.getByTestId('agent-sidebar')).toBeVisible({ timeout: 30_000 });
  const dialog = page.getByRole('dialog');
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if ((await dialog.count()) > 0) {
      const close = dialog.getByRole('button', { name: 'Close' });
      if ((await close.count()) > 0) {
        await close.first().click();
        await expect(dialog).toHaveCount(0);
      }
      return;
    }
    await page.waitForTimeout(100);
  }
}

/** Closes the agentic query config dialog through its real close control. */
async function closeCapabilitiesDialog(dialog: ReturnType<Page['getByRole']>): Promise<void> {
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
}

/** Opens the existing agent config modal for a role from the real sidebar. */
async function openAgentConfig(page: Page, role = 'builder') {
  await page.getByTestId(`agent-sidebar-row-${role}`).click();
  const modal = page.getByTestId('agent-config-modal');
  await expect(modal).toBeVisible();
  return modal;
}

async function selectCodexWithModel(
  page: Page,
  modal: ReturnType<Page['getByTestId']>,
  modelPattern: RegExp
): Promise<void> {
  await modal.getByTitle('Select Harness').click();
  const codexOption = page.getByRole('option', { name: 'Codex (SDK)', exact: true });
  await expect(codexOption).toBeVisible();
  await codexOption.click();

  await modal.getByTitle('Select model').click();
  await page.getByRole('option', { name: modelPattern }).first().click();
}

async function saveAndClose(modal: ReturnType<Page['getByTestId']>): Promise<void> {
  const save = modal.getByRole('button', { name: 'Save Configuration' });
  await expect(save).toBeEnabled();
  await save.click();
  await modal.getByRole('button', { name: 'Close' }).click();
  await expect(modal).toHaveCount(0);
}

/** Opens the agentic query config dialog that hosts the existing refresh control. */
async function openCapabilitiesRefresh(page: Page) {
  await page.keyboard.press('Control+Shift+F');
  const bar = page.getByTestId('agentic-query-config-bar');
  await expect(bar).toBeVisible({ timeout: 15_000 });
  await bar.getByRole('button', { name: 'Configure' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

async function claimRefreshCommand(
  client: ConvexHttpClient,
  sessionId: SessionId,
  machineId: string
): Promise<ClaimedRefreshCommand> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const claimed = await client.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId,
    });
    if (claimed?.type === 'daemon.refreshCapabilities') {
      return claimed as unknown as ClaimedRefreshCommand;
    }
    if (claimed) {
      await client.mutation(api.daemon.machineCommandInbox.acknowledge, {
        sessionId,
        commandId: claimed.commandId,
      });
      continue;
    }
    await sleep(250);
  }
  throw new Error(`No daemon.refreshCapabilities command reached ${machineId} within 20 s`);
}

async function publishAndAcknowledge(
  client: ConvexHttpClient,
  sessionId: SessionId,
  machineId: string,
  command: ClaimedRefreshCommand,
  availableModels: Record<string, string[]>
): Promise<void> {
  await client.mutation(api.machines.refreshCapabilities, {
    sessionId,
    machineId,
    availableHarnesses: ['codex-sdk', 'claude-sdk'],
    availableModels,
  });
  await client.mutation(api.machines.reportCapabilitiesRefreshResult, {
    sessionId,
    batchId: command.batchId,
    machineId,
    status: 'completed',
  });
  await client.mutation(api.daemon.machineCommandInbox.acknowledge, {
    sessionId,
    commandId: command.commandId,
  });
}

async function waitForSavedModel(
  client: ConvexHttpClient,
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  role: string,
  model: string
): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const form = await client.query(api.agents.getStartFormData, { sessionId, chatroomId, role });
    if (form?.defaults?.model === model) return;
    await sleep(200);
  }
  throw new Error(`Saved model for ${role} never became ${model}`);
}

test.describe('Codex model refresh', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('publishes a runtime-only Codex model through the existing refresh and keeps the selection', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(150_000);

    const sessionId = await readSessionId(page);
    const client = new ConvexHttpClient(getConvexUrl());

    // Machine A: the selected machine. Machine B is isolation evidence and is
    // deliberately not heartbeated so it never appears in the UI pickers.
    const machineId = await seedConnectedMachine(client, sessionId, {
      hostname: 'e2e-codex-refresh',
      idPrefix: 'e2e-codex-refresh',
    });
    await client.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['codex-sdk', 'claude-sdk'],
      availableModels: { 'codex-sdk': OLD_CODEX_MODELS, 'claude-sdk': CLAUDE_MODELS },
    });
    const isolatedMachineId = `e2e-codex-refresh-isolated-${crypto.randomUUID()}`;
    // Owned by a different user so it never appears in this session's pickers,
    // while still proving machine A's refresh cannot write machine B.
    const otherSessionId = `e2e-codex-refresh-other-${crypto.randomUUID()}` as SessionId;
    const otherLogin = await client.mutation(api.auth.loginAnon, { sessionId: otherSessionId });
    expect(otherLogin.success).toBe(true);
    await client.mutation(api.machines.register, {
      sessionId: otherSessionId,
      machineId: isolatedMachineId,
      hostname: 'e2e-codex-refresh-isolated',
      os: 'linux',
      availableHarnesses: ['codex-sdk', 'claude-sdk'],
      availableModels: ISOLATED_MACHINE_MODELS,
    });

    const { chatroomId } = await client.mutation(api.chatrooms.createWithWorkspace, {
      sessionId,
      teamStructureId: 'trio@1',
      machineId,
      workingDir: WORKING_DIR,
    });

    await page.goto(`/app/chatroom?id=${chatroomId}`);
    await dismissSetupWorkspace(page);

    // Existing agent config: choose Codex and the old (fallback) model.
    let modal = await openAgentConfig(page);
    await selectCodexWithModel(page, modal, /gpt 5\.4 mini/i);
    await saveAndClose(modal);
    await waitForSavedModel(client, sessionId, chatroomId, 'builder', 'openai/gpt-5.4-mini');

    // First cycle: click the existing refresh control and stand in for the daemon.
    let dialog = await openCapabilitiesRefresh(page);
    await dialog.getByTestId('workspace-capabilities-refresh-button').click();
    const firstCommand = await claimRefreshCommand(client, sessionId, machineId);
    await publishAndAcknowledge(client, sessionId, machineId, firstCommand, {
      'codex-sdk': FUTURE_CODEX_MODELS,
      'claude-sdk': CLAUDE_MODELS,
    });
    await closeCapabilitiesDialog(dialog);

    // The reactive machine model query now feeds the existing picker.
    modal = await openAgentConfig(page);
    await modal.getByTitle('Select model').click();
    const futureOptions = page.getByRole('option', { name: /future codex/i });
    await expect(futureOptions.first()).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByRole('option', { name: /future codex \[reasoning=low\]/i })
    ).toBeVisible();
    await expect(
      page.getByRole('option', { name: /future codex \[reasoning=high\]/i })
    ).toBeVisible();
    // The old catalog-only fixture and disallowed efforts are gone.
    await expect(page.getByRole('option', { name: /gpt 5\.4 mini/i })).toHaveCount(0);
    await expect(
      page.getByRole('option', { name: /\[reasoning=(ultra|minimal|persistent)\]/i })
    ).toHaveCount(0);

    await futureOptions.first().click();
    await saveAndClose(modal);
    await waitForSavedModel(client, sessionId, chatroomId, 'builder', 'openai/future-codex');

    // Reload: the persisted selection and the refreshed choices survive.
    await page.reload();
    await dismissSetupWorkspace(page);
    modal = await openAgentConfig(page);
    await expect(modal.getByTitle('Select model')).toContainText(/future codex/i);
    await modal.getByTitle('Select model').click();
    const highVariant = page.getByRole('option', {
      name: /future codex \[reasoning=high\]/i,
    });
    await expect(highVariant).toBeVisible();
    // Re-select the already-saved variant to dismiss the picker cleanly.
    await highVariant.click();
    await modal.getByRole('button', { name: 'Close' }).click();

    // Real backend state: exact replacement, unchanged Claude, isolated machine untouched.
    const machineModels = await client.query(api.machines.getMachineModels, {
      sessionId,
      machineId,
    });
    expect(machineModels.availableModels).toEqual({
      'codex-sdk': FUTURE_CODEX_MODELS,
      'claude-sdk': CLAUDE_MODELS,
    });
    const isolatedModels = await client.query(api.machines.getMachineModels, {
      sessionId: otherSessionId,
      machineId: isolatedMachineId,
    });
    expect(isolatedModels.availableModels).toEqual(ISOLATED_MACHINE_MODELS);

    // Second cycle: an unchanged refresh. Respect the backend 10 s cooldown and
    // the UI's 8 s timer instead of clicking early.
    await sleep(10_500);
    dialog = await openCapabilitiesRefresh(page);
    await dialog.getByTestId('workspace-capabilities-refresh-button').click();
    const secondCommand = await claimRefreshCommand(client, sessionId, machineId);
    await publishAndAcknowledge(client, sessionId, machineId, secondCommand, {
      'codex-sdk': FUTURE_CODEX_MODELS,
      'claude-sdk': CLAUDE_MODELS,
    });
    await closeCapabilitiesDialog(dialog);

    const afterUnchanged = await client.query(api.machines.getMachineModels, {
      sessionId,
      machineId,
    });
    expect(afterUnchanged.availableModels).toEqual(machineModels.availableModels);

    modal = await openAgentConfig(page);
    await expect(modal.getByTitle('Select model')).toContainText(/future codex/i);
    await modal.getByRole('button', { name: 'Close' }).click();
  });
});
