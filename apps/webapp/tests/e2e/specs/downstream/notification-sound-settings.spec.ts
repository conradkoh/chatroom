import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures/downstream.fixture';
import { createChatroom, openChatroom } from '../../support/chatroom-seed';
import { installAudioToneRecorder, readAudioTones } from '../../support/notification-sound-audio';
import { TAG_DOWNSTREAM, TAG_MAIN } from '../../support/tags';

/**
 * The notification sound settings dialog previews every profile at the audio
 * boundary, plays one preview when the volume slider settles, restores the
 * defaults on reset, and the header mute toggle persists its state.
 */

const SETTINGS_KEY = 'chatroom:notification-sound-settings';

/** Profile frequencies in hertz, from the notification sound specification. */
const PROFILE_TONES = {
  subtle: [784],
  standard: [784, 1175],
  urgent: [784, 1175, 784, 1175],
  bright: [784, 988, 1175],
  alarm: [988, 1175, 988, 988, 1175, 988, 988, 1175, 988],
} as const;

type SoundProfileId = keyof typeof PROFILE_TONES;

const PROFILE_ORDER: SoundProfileId[] = ['subtle', 'standard', 'urgent', 'bright', 'alarm'];

interface StoredSoundSettings {
  muted: boolean;
  profile: string;
  volume: number;
}

/** The dev-only react-grab script loads from unpkg; its network failure is not app noise. */
const DEV_SCRIPT_URL = /unpkg\.com\/react-grab/;

/** Collects browser console errors and uncaught page errors for a later assertion. */
function watchForErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    if (DEV_SCRIPT_URL.test(message.text()) || DEV_SCRIPT_URL.test(message.location().url)) return;
    errors.push(`console error: ${message.text()} (${message.location().url})`);
  });
  page.on('pageerror', (error) => {
    errors.push(`page error: ${error.message}`);
  });
  return errors;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isStoredSoundSettings(value: unknown): value is StoredSoundSettings {
  if (!isRecord(value)) return false;
  return (
    typeof value.muted === 'boolean' &&
    typeof value.profile === 'string' &&
    typeof value.volume === 'number'
  );
}

/** Reads the persisted sound settings from localStorage. */
async function readStoredSettings(page: Page): Promise<StoredSoundSettings> {
  const raw = await page.evaluate((key) => localStorage.getItem(key), SETTINGS_KEY);
  if (raw === null) throw new Error(`missing localStorage key ${SETTINGS_KEY}`);
  const parsed: unknown = JSON.parse(raw);
  if (!isStoredSoundSettings(parsed)) throw new Error(`invalid sound settings: ${raw}`);
  return parsed;
}

test.describe('notification sound settings dialog', { tag: [TAG_DOWNSTREAM, TAG_MAIN] }, () => {
  test.describe.configure({ timeout: 120_000 });

  test('previews every profile, one settled volume preview, reset and mute', async ({
    authenticatedPage: page,
  }) => {
    const errors = watchForErrors(page);
    await installAudioToneRecorder(page);
    const room = await createChatroom(page);
    await openChatroom(page, room.chatroomId);

    const toggle = page.getByTestId('notification-sound-toggle');
    await expect(toggle).toBeVisible({ timeout: 15_000 });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');

    await toggle.click({ button: 'right' });
    await page.getByTestId('notification-sound-open-settings').click();

    const dialog = page.getByTestId('notification-sound-settings-dialog');
    await expect(dialog).toBeVisible({ timeout: 15_000 });

    // Each profile click schedules its own tone sequence once.
    for (const id of PROFILE_ORDER) {
      const before = (await readAudioTones(page)).length;
      const option = dialog.getByTestId(`notification-sound-profile-${id}`);
      await option.click();
      await expect(option.getByRole('radio')).toBeChecked();
      await expect
        .poll(async () => (await readAudioTones(page)).length - before)
        .toBe(PROFILE_TONES[id].length);
      const tones = (await readAudioTones(page)).slice(before);
      expect(
        tones.map((tone) => tone.frequency),
        id
      ).toEqual(PROFILE_TONES[id]);
      expect(
        tones.every((tone) => tone.type === 'triangle'),
        id
      ).toBe(true);
      expect((await readStoredSettings(page)).profile, id).toBe(id);
      expect(errors, `profile ${id}`).toEqual([]);
    }

    // The slider plays one preview of the current profile after the debounce settles.
    const slider = dialog.getByTestId('notification-sound-volume-slider');
    await expect(slider).toHaveValue('75');
    const sliderTonesBefore = (await readAudioTones(page)).length;
    await slider.focus();
    await slider.press('ArrowLeft');
    await expect(slider).toHaveValue('70');
    await expect(dialog.getByText('Volume: 70%')).toBeVisible();
    expect(await readStoredSettings(page)).toMatchObject({ profile: 'alarm', volume: 0.7 });
    await expect
      .poll(async () => (await readAudioTones(page)).length - sliderTonesBefore)
      .toBe(PROFILE_TONES.alarm.length);
    await page.waitForTimeout(300);
    const sliderTones = (await readAudioTones(page)).slice(sliderTonesBefore);
    expect(sliderTones.map((tone) => tone.frequency)).toEqual(PROFILE_TONES.alarm);
    expect(errors, 'volume preview').toEqual([]);

    // Reset restores the default profile and volume and previews them once.
    const resetTonesBefore = (await readAudioTones(page)).length;
    await dialog.getByTestId('notification-sound-settings-reset').click();
    await expect(
      dialog.getByTestId('notification-sound-profile-standard').getByRole('radio')
    ).toBeChecked();
    await expect(slider).toHaveValue('75');
    await expect(dialog.getByText('Volume: 75%')).toBeVisible();
    expect(await readStoredSettings(page)).toEqual({
      muted: false,
      profile: 'standard',
      volume: 0.75,
    });
    await expect
      .poll(async () => (await readAudioTones(page)).length - resetTonesBefore)
      .toBe(PROFILE_TONES.standard.length);
    const resetTones = (await readAudioTones(page)).slice(resetTonesBefore);
    expect(resetTones.map((tone) => tone.frequency)).toEqual(PROFILE_TONES.standard);
    expect(errors, 'reset').toEqual([]);

    // The header mute toggle flips aria-pressed and persists the muted flag.
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect((await readStoredSettings(page)).muted).toBe(true);

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect((await readStoredSettings(page)).muted).toBe(false);
    expect(errors, 'dialog flow').toEqual([]);
  });
});
