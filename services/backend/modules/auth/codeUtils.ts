/**
 * Utility functions for generating and validating login codes
 *
 * The code is a bearer credential: `auth.verifyLoginCode` consumes it and
 * creates a browser session. It must therefore come from a cryptographic RNG,
 * never `Math.random`.
 */

/** 32 characters. An 8-character code carries 40 bits of entropy. */
const LOGIN_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LOGIN_CODE_LENGTH = 8;

/**
 * Generates a cryptographically random 8-character alphanumeric code (uppercase
 * only). Excludes ambiguous characters like 0, O, 1, I to avoid confusion.
 */
export const generateLoginCode = (): string => {
  // 256 is a multiple of the 32-character alphabet, so the modulo is unbiased.
  const bytes = new Uint8Array(LOGIN_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < LOGIN_CODE_LENGTH; i++) {
    code += LOGIN_CODE_ALPHABET.charAt((bytes[i] ?? 0) % LOGIN_CODE_ALPHABET.length);
  }
  return code;
};

/**
 * Calculates the expiration timestamp for a login code (1 minute from creation)
 */
export const getCodeExpirationTime = (): number => {
  const now = Date.now();
  const oneMinuteInMs = 60 * 1000;
  return now + oneMinuteInMs;
};

/**
 * Formats a login code with a dash in the middle for better readability
 * Example: "ABCD1234" becomes "ABCD-1234"
 */
export const formatLoginCode = (code: string): string => {
  if (code.length !== 8) return code;
  return `${code.slice(0, 4)}-${code.slice(4)}`;
};

/**
 * Checks if a login code has expired
 */
export const isCodeExpired = (expiresAt: number): boolean => {
  return Date.now() > expiresAt;
};
