/**
 * SHA-256 helper shared by the backend domain modules.
 *
 * Uses the Web Crypto API, which exists in the Convex edge runtime and in
 * Node >= 20. No Convex or Node imports, so the CLI can bundle it too.
 */

/** Lowercase hex SHA-256 of a UTF-8 string. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
