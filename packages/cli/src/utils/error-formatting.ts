/**
 * Error formatting utilities for consistent CLI error messages
 */

import { AUTH_LOGIN_HINT } from './cli-command-formatting.js';
import { sanitizeForTerminal } from './terminal-safety.js';

/**
 * Format an error message with optional suggestions
 */
export function formatError(message: string, suggestions?: string[]): void {
  console.error(`❌ ${message}`);
  if (suggestions && suggestions.length > 0) {
    console.error('');
    suggestions.forEach((suggestion) => {
      console.error(`💡 ${suggestion}`);
    });
  }
}

/**
 * Format a validation error with got/expected pattern
 */
export function formatValidationError(field: string, value: string, expected: string): void {
  formatError(`Invalid ${field}`, [`Got: ${value}`, `Expected: ${expected}`]);
}

/**
 * Format a file access error
 */
export function formatFileError(operation: string, filePath: string, reason?: string): void {
  const message = `Cannot ${operation} file: ${filePath}`;
  if (reason) {
    formatError(message, [`Reason: ${reason}`]);
  } else {
    console.error(`❌ ${message}`);
  }
}

/**
 * Format an authentication error
 */
function printNotAuthenticatedBlock(
  heading: string,
  otherUrls: string[] | undefined,
  commandSuffix: string
): void {
  console.error(heading);

  if (otherUrls && otherUrls.length > 0) {
    console.error(`\n💡 You have sessions for other environments:`);
    for (const url of otherUrls) {
      console.error(`   • ${url}`);
    }
    console.error(`\n   To use a different environment, set CHATROOM_CONVEX_URL:`);
    console.error(`   CHATROOM_CONVEX_URL=${otherUrls[0]} chatroom ${commandSuffix}`);
    console.error(`\n   Or to authenticate for the current environment:`);
  }

  console.error(`   ${AUTH_LOGIN_HINT}`);
}

export function formatAuthError(currentUrl?: string, otherUrls?: string[]): void {
  printNotAuthenticatedBlock(
    `❌ Not authenticated${currentUrl ? ` for: ${currentUrl}` : ''}`,
    otherUrls,
    '<command>'
  );
}

/**
 * Print the not-authenticated block for one command, with the other session
 * URLs and the login hint. The command name fills the env-var example line.
 */
export function formatNotAuthenticatedForError(
  convexUrl: string,
  otherUrls: string[],
  command: string
): void {
  printNotAuthenticatedBlock(`❌ Not authenticated for: ${convexUrl}`, otherUrls, `${command} ...`);
}

/** Print the invalid chatroom ID line shared by command error handlers. */
export function formatInvalidChatroomIdError(id: string | undefined): void {
  console.error(
    `❌ Invalid chatroom ID format: ID must be 20-40 characters (got ${id?.length || 0})`
  );
}

/**
 * Format a chatroom ID validation error
 */
export function formatChatroomIdError(chatroomId: string | undefined): void {
  formatValidationError(
    'chatroom ID format',
    `ID must be 20-40 characters (got ${chatroomId?.length || 0})`,
    '20-40 character string'
  );
}

/**
 * Check if an error is a network/connectivity error (backend unreachable)
 * as opposed to an application-level error (auth invalid, etc.)
 */
function hasNetworkErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return (error as { code: string }).code;
  }
  return undefined;
}

const NETWORK_ERROR_SUBSTRINGS = [
  'fetch failed',
  'failed to fetch',
  'econnrefused',
  'enotfound',
  'etimedout',
  'network',
  'connection refused',
  'socket hang up',
  'dns',
] as const;

function isNetworkErrorMessage(msg: string): boolean {
  return NETWORK_ERROR_SUBSTRINGS.some((s) => msg.includes(s));
}

function isNetworkErrorCode(code: string | undefined): boolean {
  if (!code) return false;
  return (
    code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'ETIMEDOUT' || code === 'ECONNRESET'
  );
}

export function isNetworkError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  const code = hasNetworkErrorCode(error);
  return isNetworkErrorMessage(msg) || isNetworkErrorCode(code);
}

/**
 * Format a connectivity error message for when the backend is unreachable
 */
export function formatConnectivityError(error: unknown, backendUrl?: string): void {
  const err = error instanceof Error ? error : new Error(String(error));
  const safeBackendUrl = backendUrl ? sanitizeForTerminal(backendUrl) : undefined;
  console.error(`\n❌ Could not reach the backend${safeBackendUrl ? ` at ${safeBackendUrl}` : ''}`);
  console.error(`   ${sanitizeForTerminal(err.message)}`);
  console.error(`\n   Your session may still be valid. Please check:`);
  console.error(`   • Network connectivity`);
  console.error(`   • Whether the backend service is running`);
  if (safeBackendUrl) {
    console.error(`   • CHATROOM_CONVEX_URL is correct (currently: ${safeBackendUrl})`);
  }
  console.error(`\n   Try again once the backend is reachable.`);
}
