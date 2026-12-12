/**
 * The fleet image reference rule.
 *
 * The tag carries the CLI version, so a machine always runs the CLI that the
 * host runs and `list` shows a stale image.
 */

export const FLEET_IMAGE_REPOSITORY = 'ghcr.io/conradkoh/chatroom-ephemeral';

export function fleetImageRef(version: string): string {
  return `${FLEET_IMAGE_REPOSITORY}:${version}`;
}
