/**
 * Map the host's Convex URL to an address that a container can reach.
 *
 * A loopback host address is the host itself, not the container. On macOS and
 * Windows the Docker runtime exposes the host as `host.docker.internal`, so a
 * loopback URL is rewritten to that name and keeps its port and path. A hosted
 * URL is reachable from both the host and the container, so it is unchanged.
 *
 * The mapping is a reachability rule, not string equality: create proves it by
 * observing the machine register in the host's own deployment.
 */

import { FleetCauseError } from '../../daemon/ephemeral/runtime/errors.js';

export interface ContainerUrlPlan {
  hostUrl: string;
  containerUrl: string;
  mapped: boolean;
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Map one host URL to a container-reachable URL. An invalid URL fails create. */
// fallow-ignore-next-line complexity
export function planContainerConvexUrl(hostUrl: string): ContainerUrlPlan {
  let url: URL;
  try {
    url = new URL(hostUrl);
  } catch {
    throw new FleetCauseError('backend-unavailable', `Invalid CHATROOM_CONVEX_URL: ${hostUrl}`, [
      'Set CHATROOM_CONVEX_URL to an http:// or https:// URL, or unset it for the default.',
    ]);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new FleetCauseError(
      'backend-unavailable',
      `Invalid CHATROOM_CONVEX_URL scheme: ${url.protocol}`,
      ['Set CHATROOM_CONVEX_URL to an http:// or https:// URL, or unset it for the default.']
    );
  }

  if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    return { hostUrl, containerUrl: hostUrl, mapped: false };
  }

  const port = url.port.length > 0 ? `:${url.port}` : '';
  const path = url.pathname === '/' ? '' : url.pathname;
  return {
    hostUrl,
    containerUrl: `${url.protocol}//host.docker.internal${port}${path}${url.search}`,
    mapped: true,
  };
}
