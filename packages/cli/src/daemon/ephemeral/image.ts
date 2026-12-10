/**
 * The fleet image reference rule.
 *
 * Slice 1 pins one local image built from the current branch. The tag carries
 * the CLI version so `list` shows when a container runs a stale image.
 */

const IMAGE_REPOSITORY = 'chatroom-ephemeral';

export function fleetImageRef(version: string): string {
  return `${IMAGE_REPOSITORY}:${version}`;
}
