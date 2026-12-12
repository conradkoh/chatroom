/**
 * The fleet image reference rule.
 *
 * The tag carries the CLI version, so a machine runs the CLI that its host
 * runs. `list` shows when a machine runs a stale image.
 */

export const FLEET_IMAGE_REPOSITORY = 'ghcr.io/conradkoh/chatroom-ephemeral';

export function fleetImageRef(version: string): string {
  return `${FLEET_IMAGE_REPOSITORY}:${version}`;
}
