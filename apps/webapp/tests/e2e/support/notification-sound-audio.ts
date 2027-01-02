import type { Page } from '@playwright/test';

/** One oscillator start observed at the browser Web Audio boundary. */
export interface RecordedAudioTone {
  /** Oscillator frequency in hertz, read when `start()` runs. */
  frequency: number;
  /** Oscillator waveform, read when `start()` runs. */
  type: string;
  /** `performance.now()` milliseconds when `start()` runs. */
  startedAt: number;
}

interface RecorderWindow extends Window {
  __recordedAudioTones?: RecordedAudioTone[];
}

/**
 * Records every `OscillatorNode.start()` call in the browser.
 *
 * The app plays each tone as one oscillator on a shared `AudioContext`. Wrapping
 * `createOscillator` observes that boundary without changing playback. Install
 * the recorder before a navigation so the page scripts see the wrapper.
 */
export async function installAudioToneRecorder(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const tones: RecordedAudioTone[] = [];
    (window as unknown as RecorderWindow).__recordedAudioTones = tones;

    const AudioContextCtor = window.AudioContext;
    if (!AudioContextCtor) return;

    const originalCreateOscillator = AudioContextCtor.prototype.createOscillator;
    AudioContextCtor.prototype.createOscillator = function createOscillator(
      this: BaseAudioContext
    ): OscillatorNode {
      const oscillator = originalCreateOscillator.call(this);
      const originalStart = oscillator.start.bind(oscillator);
      oscillator.start = (when?: number) => {
        tones.push({
          frequency: oscillator.frequency.value,
          type: oscillator.type,
          startedAt: performance.now(),
        });
        originalStart(when);
      };
      return oscillator;
    };
  });
}

/** Reads every oscillator start recorded on the current page, in call order. */
export async function readAudioTones(page: Page): Promise<RecordedAudioTone[]> {
  return page.evaluate(() => (window as unknown as RecorderWindow).__recordedAudioTones ?? []);
}
