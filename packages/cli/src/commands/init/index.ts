/**
 * Chatroom Init Command
 *
 * Detects AGENTS.md and CLAUDE.md in the target directory and updates the
 * Chatroom Integration section (Section 6) in any it finds. If neither file
 * exists, creates AGENTS.md with the section as its sole content.
 *
 * Phase 6b: Migrated to Effect-TS services with typed error handling.
 */

import path from 'path';

import { getInitSection6Template } from '@workspace/backend/prompts/cli/init/section6-template.js';
import { Effect, Layer } from 'effect';

import type { InitDeps } from './deps.js';
import { InitFsService } from './init-fs-service.js';
import { resolveInitSectionText } from './resolve-section.js';
import { createConvexTemplateBackend } from '../../infrastructure/templates/index.js';

// ─── Re-exports for testing ────────────────────────────────────────────────

export type { InitDeps } from './deps.js';

// ─── Constants ─────────────────────────────────────────────────────────────

/** Files to scan for, in order */
const SUPPORTED_FILES = ['AGENTS.md', 'CLAUDE.md'] as const;

// ─── Types ─────────────────────────────────────────────────────────────────

export interface InitOptions {
  dir?: string | undefined;
}

export interface InitResult {
  filesModified: string[];
  filesSkipped: string[];
  filesCreated: string[];
}

// ─── Default Deps Factory ──────────────────────────────────────────────────

async function createDefaultDeps(): Promise<InitDeps> {
  const fs = await import('fs/promises');
  return {
    fs: {
      access: async (p) => {
        await fs.access(p);
      },
      readFile: async (p, encoding) => {
        return fs.readFile(p, encoding);
      },
      writeFile: async (p, content, encoding) => {
        await fs.writeFile(p, content, encoding);
      },
    },
    templates: createConvexTemplateBackend(),
  };
}

/**
 * Build Effect Layer from InitDeps (for backward-compat with tests)
 */
function layerFromDeps(deps: InitDeps): Layer.Layer<InitFsService> {
  return Layer.succeed(InitFsService, {
    access: (p) =>
      Effect.tryPromise({
        try: () => deps.fs.access(p),
        catch: () => new Error(''),
      }).pipe(
        Effect.map(() => true),
        Effect.catch(() => Effect.succeed(false))
      ),
    readFile: (p, enc) =>
      Effect.tryPromise({
        try: () => deps.fs.readFile(p, enc as BufferEncoding),
        catch: (e) => (e instanceof Error ? e : new Error(String(e))),
      }),
    writeFile: (p, content, enc) =>
      Effect.tryPromise({
        try: () => deps.fs.writeFile(p, content, enc as BufferEncoding),
        catch: (e) => (e instanceof Error ? e : new Error(String(e))),
      }),
  });
}

// ─── Helpers ───────────────────────────────────────────────────────────────

function hasIntegrationSection(content: string): boolean {
  return content.includes('<chatroom>');
}

function replaceIntegrationSection(content: string, newSection: string): string {
  const start = content.indexOf('<chatroom>');
  const end = content.indexOf('</chatroom>');
  if (start === -1 || end === -1) {
    // Tags not found — fall back to append
    return content + '\n\n' + newSection;
  }
  const before = content.slice(0, start).replace(/\s+$/, '');
  return before + '\n\n' + newSection;
}

// ─── Effect Programs ───────────────────────────────────────────────────────

/**
 * Pure Effect program for initializing chatroom integration.
 * Errors are logged and caught internally — never fails externally.
 */
// fallow-ignore-next-line unused-export
export const initEffect = (
  options: InitOptions = {},
  sectionText: string = getInitSection6Template()
): Effect.Effect<InitResult, never, InitFsService> =>
  Effect.gen(function* () {
    const fsService = yield* InitFsService;
    const targetDir = options.dir ?? process.cwd();

    const result: InitResult = {
      filesModified: [],
      filesSkipped: [],
      filesCreated: [],
    };

    // Scan for supported files
    const foundFiles: string[] = [];
    for (const filename of SUPPORTED_FILES) {
      const filePath = path.join(targetDir, filename);
      const exists = yield* fsService.access(filePath);
      if (exists) {
        foundFiles.push(filename);
      }
    }

    if (foundFiles.length === 0) {
      // No supported files found — create AGENTS.md
      const agentsPath = path.join(targetDir, 'AGENTS.md');
      yield* fsService.writeFile(agentsPath, sectionText, 'utf-8').pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            result.filesCreated.push('AGENTS.md');
            console.log('✅ Created AGENTS.md with CHATROOM INTEGRATION section');
          })
        ),
        Effect.catch((err) =>
          Effect.sync(() => {
            console.error(`❌ Failed to create AGENTS.md: ${err}`);
          })
        )
      );
    } else {
      // Process each found file
      for (const filename of foundFiles) {
        const filePath = path.join(targetDir, filename);

        // Read file — log error and continue if failed
        const contentResult = yield* fsService.readFile(filePath, 'utf-8').pipe(
          Effect.map((content) => ({ success: true as const, content })),
          Effect.catch((err) =>
            Effect.sync(() => {
              console.error(`❌ Failed to read ${filename}: ${err}`);
              return { success: false as const };
            })
          )
        );

        if (!contentResult.success) {
          continue;
        }

        const content = contentResult.content;

        /** Write the resolved section and record the outcome for one file. */
        const writeSection = (nextContent: string, successMessage: string) =>
          fsService.writeFile(filePath, nextContent, 'utf-8').pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                result.filesModified.push(filename);
                console.log(successMessage);
              })
            ),
            Effect.catch((err) =>
              Effect.sync(() => {
                console.error(`❌ Failed to update ${filename}: ${err}`);
              })
            )
          );

        if (hasIntegrationSection(content)) {
          // Replace existing section
          yield* writeSection(
            replaceIntegrationSection(content, sectionText),
            `✅ Updated CHATROOM INTEGRATION section in ${filename}`
          );
        } else {
          // Append section
          yield* writeSection(
            content + '\n\n---\n\n' + sectionText,
            `✅ Added CHATROOM INTEGRATION section to ${filename}`
          );
        }
      }
    }

    // Print summary
    yield* Effect.sync(() => {
      console.log('');
      console.log('Summary:');
      if (result.filesCreated.length > 0) {
        console.log(`  Created : ${result.filesCreated.join(', ')}`);
      }
      if (result.filesModified.length > 0) {
        console.log(`  Updated : ${result.filesModified.join(', ')}`);
      }
      if (result.filesSkipped.length > 0) {
        console.log(
          `  Skipped : ${result.filesSkipped.join(', ')} (already has integration section)`
        );
      }

      const totalActions =
        result.filesCreated.length + result.filesModified.length + result.filesSkipped.length;
      if (totalActions === 0) {
        console.log('  Nothing to do.');
      }
    });

    return result;
  });

// ─── Entry Point (public API — unchanged signature) ──────────────────────

/**
 * Initialize chatroom integration in a project directory.
 */
export async function init(options: InitOptions = {}, deps?: InitDeps): Promise<InitResult> {
  const d = deps ?? (await createDefaultDeps());
  const sectionText = await resolveInitSectionText(d.templates);
  const layer = layerFromDeps(d);

  return Effect.runPromise(initEffect(options, sectionText).pipe(Effect.provide(layer)));
}
