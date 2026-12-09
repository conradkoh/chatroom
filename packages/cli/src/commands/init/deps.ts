/**
 * Init Deps — dependency interfaces for the init command.
 *
 * Applies interface segregation: the command declares exactly which
 * dependencies it needs, so tests only mock what's relevant.
 */

import type { CliTemplateBackend } from '../../infrastructure/templates/index.js';

/** File system operations for project initialization */
export interface InitFsOps {
  access: (path: string) => Promise<void>;
  readFile: (path: string, encoding: BufferEncoding) => Promise<string>;
  writeFile: (path: string, content: string, encoding: BufferEncoding) => Promise<void>;
}

/**
 * All external dependencies for the init command.
 *
 * - `fs`: File system operations for reading and writing agent files
 * - `templates`: Template port; production uses the Convex adapter, tests use a fake
 */
export interface InitDeps {
  fs: InitFsOps;
  templates: CliTemplateBackend;
}
