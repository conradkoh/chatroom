import type { Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';

import { expect, test } from '../../fixtures/downstream.fixture';
import { createChatroom, openChatroom } from '../../support/chatroom-seed';
import { TAG_DOWNSTREAM } from '../../support/tags';
import { seedConnectedMachine } from '../../support/wizard-seed';

const WORKING_DIR = '/e2e/model-presets';
const HOSTNAME = 'e2e-model-presets';
const PRESET_NAME = 'Deep work';
const FIRST_MODEL = 'claude-opus-4-8';
const SECOND_MODEL = 'claude-sonnet-4-6';

/** A room plus its connected machine, workspace and two configured agents. */
async function seedRoom(page: Page) {
  const { client, sessionId, chatroomId } = await createChatroom(page);
  const machineId = await seedConnectedMachine(client, sessionId, {
    hostname: HOSTNAME,
    idPrefix: 'e2e-presets',
  });
  const workspace = await client.mutation(api.workspaces.registerWorkspace, {
    sessionId,
    chatroomId,
    machineId,
    workingDir: WORKING_DIR,
    hostname: HOSTNAME,
    registeredBy: HOSTNAME,
  });

  for (const role of ['planner', 'builder']) {
    await client.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId: workspace,
      role,
      machineId,
      agentHarness: 'opencode-sdk',
      model: FIRST_MODEL,
      workingDir: WORKING_DIR,
    });
  }

  return { client, sessionId, chatroomId, machineId, workspace };
}

const presetTrigger = (page: Page) => page.getByTestId('preset-trigger');

test.describe('Model presets', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 1440, height: 1000 } });

  test('saves, updates, marks and deletes a preset without touching agent configuration', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(120_000);
    const { client, sessionId, chatroomId, machineId, workspace } = await seedRoom(page);
    await openChatroom(page, chatroomId);
    await expect(page.getByTestId('preset-trigger')).toBeVisible({ timeout: 15_000 });

    // Save the current configuration under a name through the preset editor.
    await expect(presetTrigger(page)).toHaveText(/No preset/);
    await presetTrigger(page).click();
    await page.getByTestId('preset-save-new').click();
    await expect(page.getByTestId('preset-editor-dialog')).toBeVisible();
    await expect(page.getByTestId('preset-editor-row-planner')).toBeVisible();
    await page.getByTestId('preset-name-input').fill(PRESET_NAME);
    await expect(page.getByTestId('preset-save-submit')).toBeEnabled();
    await page.getByTestId('preset-save-submit').click();

    await expect(presetTrigger(page)).toHaveText(PRESET_NAME);
    await expect(presetTrigger(page)).toHaveAttribute('data-modified', 'false');
    await expect(page.getByTestId('preset-apply-active')).toHaveCount(0);

    // The active preset survives a reload.
    await openChatroom(page, chatroomId);
    await expect(presetTrigger(page)).toHaveText(PRESET_NAME);

    // Change one agent by hand: the marker and the Apply preset action appear.
    await client.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId: workspace,
      role: 'planner',
      machineId,
      agentHarness: 'opencode-sdk',
      model: SECOND_MODEL,
      workingDir: WORKING_DIR,
    });

    await expect(presetTrigger(page)).toHaveAttribute('data-modified', 'true');
    await expect(page.getByTestId('preset-apply-active')).toBeVisible();

    // The deviation action opens the apply preview for the stored preset.
    await page.getByTestId('preset-apply-active').click();
    await expect(page.getByTestId('preset-apply-dialog')).toBeVisible();
    await page.getByTestId('preset-apply-cancel').click();
    await expect(page.getByTestId('preset-apply-dialog')).toBeHidden();

    // Update from current opens the editor in edit mode and clears the marker on save.
    // The single preset in this room is active, so it carries the blue save icon.
    await presetTrigger(page).click();
    await expect(
      page.getByTestId(`preset-update-from-current-${PRESET_NAME}`).locator('svg.lucide-save')
    ).toBeVisible();
    await page.getByTestId(`preset-update-from-current-${PRESET_NAME}`).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Edit preset' })).toBeVisible();
    await expect(page.getByTestId('preset-save-submit')).toHaveText('Save preset');
    await page.getByTestId('preset-save-submit').click();
    await expect(page.getByTestId('preset-apply-active')).toHaveCount(0);
    await expect(presetTrigger(page)).toHaveAttribute('data-modified', 'false');

    // The pencil action opens the same editor for the stored preset.
    await presetTrigger(page).click();
    await page.getByTestId(`preset-edit-${PRESET_NAME}`).click();
    await expect(page.getByRole('heading', { name: 'Edit preset' })).toBeVisible();
    await expect(page.getByTestId('preset-name-input')).toHaveValue(PRESET_NAME);
    await page.getByTestId('preset-save-cancel').click();
    await expect(page.getByTestId('preset-editor-dialog')).toHaveCount(0);

    // Delete keeps every agent's current harness and model.
    const builderRow = page.getByTestId('agent-sidebar-row-builder');
    // Use textContent so the snapshot matches toHaveText (no CSS uppercase or line breaks).
    const modelTextBeforeDelete = (await builderRow.textContent()) ?? '';

    await presetTrigger(page).click();
    await page.getByTestId(`preset-delete-${PRESET_NAME}`).click();
    await expect(page.getByRole('alertdialog')).toContainText(`Delete preset “${PRESET_NAME}”?`);
    await page.getByTestId('preset-delete-confirm').click();

    await expect(presetTrigger(page)).toHaveText(/No preset/);
    await expect(page.getByTestId(`preset-delete-${PRESET_NAME}`)).toHaveCount(0);
    await expect(builderRow).toHaveText(modelTextBeforeDelete);
  });
});
