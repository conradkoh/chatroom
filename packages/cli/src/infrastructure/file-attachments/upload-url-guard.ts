/**
 * Upload URL guard shared by every CLI uploader that POSTs bytes to a Convex HTTP action.
 *
 * The upload POST carries the session bearer token (attachments) or backup bytes, so only send
 * it to an origin the caller can justify. Four cases are accepted: the configured backend
 * origin, the production site origin paired with a `<name>.convex.cloud` backend
 * (`<name>.convex.site`), the local site port (cloud port + 1) next to a loopback backend, and
 * one explicit origin that the authenticated backend declared for this upload.
 *
 * Pure: the caller supplies the backend URL and the error factory, so each caller keeps its own
 * error type.
 */

const CONVEX_CLOUD_SUFFIX = '.convex.cloud';
const CONVEX_SITE_SUFFIX = '.convex.site';

/** One explicit origin that the authenticated backend declared for this upload. */
export interface UploadUrlGuardOptions {
  allowedOrigin?: string | undefined;
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/** True when `uploadPort` is the Convex site port next to `backendPort`. */
function isConvexLocalSitePort(uploadPort: string, backendPort: string): boolean {
  return uploadPort !== '' && backendPort !== '' && Number(uploadPort) === Number(backendPort) + 1;
}

function parseUploadUrl(
  uploadUrl: string,
  backendUrl: string,
  rejected: (message: string) => Error
): { upload: URL; backend: URL } {
  try {
    return { upload: new URL(uploadUrl), backend: new URL(backendUrl) };
  } catch {
    throw rejected('Upload URL is not a valid URL');
  }
}

function isSupportedUploadProtocol(protocol: string): boolean {
  return protocol === 'http:' || protocol === 'https:';
}

function requiresHttps(upload: URL): boolean {
  return upload.protocol === 'http:' && !isLoopbackHostname(upload.hostname);
}

/** HTTPS is required unless the upload targets loopback (local Convex). */
function assertUploadProtocol(upload: URL, rejected: (message: string) => Error): void {
  if (!isSupportedUploadProtocol(upload.protocol)) {
    throw rejected(`Upload URL uses an unsupported protocol: ${upload.protocol}`);
  }
  if (requiresHttps(upload)) {
    throw rejected('Upload URL must use HTTPS unless it targets loopback');
  }
}

/**
 * Convex local dev serves HTTP actions on the port after the cloud port. Any
 * two loopback hosts qualify (for example localhost and 127.0.0.1), because
 * the port pairing identifies the same local deployment.
 */
function isConvexLocalSiteUrl(upload: URL, backend: URL): boolean {
  return (
    isLoopbackHostname(upload.hostname) &&
    isLoopbackHostname(backend.hostname) &&
    isConvexLocalSitePort(upload.port, backend.port)
  );
}

/** Production Convex serves HTTP actions on `<name>.convex.site`, paired with `<name>.convex.cloud`. */
function isConvexCloudSiteUrl(upload: URL, backend: URL): boolean {
  if (backend.protocol !== 'https:' || backend.port !== '') return false;
  if (!backend.hostname.endsWith(CONVEX_CLOUD_SUFFIX)) return false;

  const siteOrigin = `https://${backend.hostname.slice(
    0,
    -CONVEX_CLOUD_SUFFIX.length
  )}${CONVEX_SITE_SUFFIX}`;
  return upload.origin === siteOrigin;
}

/** Parses and normalizes the optional explicit origin. Throws on a bad value. */
function parseAllowedOrigin(
  raw: string | undefined,
  rejected: (message: string) => Error
): string | null {
  if (!raw) return null;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw rejected('Allowed upload origin is not a valid URL');
  }
  if (!isSupportedUploadProtocol(url.protocol)) {
    throw rejected(`Allowed upload origin uses an unsupported protocol: ${url.protocol}`);
  }
  return url.origin;
}

/** Origins declared by the caller: the configured backend plus one optional entry. */
function declaredOrigins(backend: URL, allowedOrigin: string | null): Set<string> {
  const origins = new Set([backend.origin]);
  if (allowedOrigin !== null) origins.add(allowedOrigin);
  return origins;
}

/** True when the upload origin is the backend, a Convex site convention, or the declared entry. */
function isAllowedUploadOrigin(upload: URL, backend: URL, allowedOrigin: string | null): boolean {
  if (isConvexLocalSiteUrl(upload, backend)) return true;
  if (isConvexCloudSiteUrl(upload, backend)) return true;
  return declaredOrigins(backend, allowedOrigin).has(upload.origin);
}

/** Throws unless the upload URL is safe to POST a bearer token or backup bytes to. */
export function assertUploadUrlAllowed(
  uploadUrl: string,
  backendUrl: string,
  rejected: (message: string) => Error,
  options: UploadUrlGuardOptions = {}
): void {
  const { upload, backend } = parseUploadUrl(uploadUrl, backendUrl, rejected);
  const allowedOrigin = parseAllowedOrigin(options.allowedOrigin, rejected);

  assertUploadProtocol(upload, rejected);
  if (isAllowedUploadOrigin(upload, backend, allowedOrigin)) return;

  throw rejected(
    `Upload URL origin ${upload.origin} does not match the configured backend ${backend.origin}`
  );
}
