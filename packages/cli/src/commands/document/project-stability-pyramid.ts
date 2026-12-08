/**
 * Static local command: print the Project Stability Pyramid.
 *
 * The document is the canonical source. Bun inlines it as text at build time, so
 * this command needs no chatroom, no authentication, and no filesystem lookup.
 */

import markdown from '../../../../../docs/conventions/project-stability-pyramid.md' with { type: 'text' };

export function printProjectStabilityPyramid(): void {
  process.stdout.write(markdown);
}
