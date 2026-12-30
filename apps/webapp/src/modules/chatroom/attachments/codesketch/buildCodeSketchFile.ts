import type { CodeSketchFile } from '@workspace/shared/domain/codesketch';
import { strToU8, zipSync } from 'fflate';

// fallow-ignore-next-line unused-export
export function buildCodeSketchZip(files: readonly CodeSketchFile[]): Uint8Array {
  const archive: Record<string, Uint8Array> = {};
  for (const file of files) archive[file.path] = strToU8(file.content);
  return zipSync(archive, { level: 6 });
}

// fallow-ignore-next-line unused-export
export function codeSketchDownloadName(name: string): string {
  const trimmed = name.trim().replace(/[\\/:*?"<>|]/g, '-');
  return `${trimmed || 'codesketch'}.codesketch`;
}

export function downloadCodeSketch(name: string, files: readonly CodeSketchFile[]): void {
  const bytes = buildCodeSketchZip(files);
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = codeSketchDownloadName(name);
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
