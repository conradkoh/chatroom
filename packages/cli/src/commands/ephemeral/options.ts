/**
 * Option validation for the `ephemeral` command group.
 *
 * `parseFormat` and `parseType` throw `FleetUsageError`; `failUsage` prints the
 * standard `❌`/`💡` text and exits 1. `failWithCause` does the same for a named
 * fleet cause.
 */

import { FleetCauseError } from '../../daemon/ephemeral/runtime/errors.js';
import { formatError, formatValidationError } from '../../utils/error-formatting.js';

export type OutputFormat = 'text' | 'json';

const SUPPORTED_TYPES = ['docker'] as const;

class FleetUsageError extends Error {
  readonly option: string;
  readonly value: string;
  readonly expected: readonly string[];

  constructor(option: string, value: string, expected: readonly string[]) {
    super(`Invalid ${option}: ${value}`);
    this.name = 'FleetUsageError';
    this.option = option;
    this.value = value;
    this.expected = expected;
  }
}

export function parseFormat(raw: string): OutputFormat {
  if (raw === 'text' || raw === 'json') return raw;
  throw new FleetUsageError('--format', raw, ['text', 'json']);
}

export function parseType(raw: string): 'docker' {
  if (raw === 'docker') return 'docker';
  throw new FleetUsageError('--type', raw, SUPPORTED_TYPES);
}

function failUsage(error: FleetUsageError): never {
  formatValidationError(error.option, error.value, error.expected.join(', '));
  process.exit(1);
}

/** Print one fleet failure in the standard style and exit 1. */
// fallow-ignore-next-line complexity
export function failWithCause(error: unknown): never {
  if (error instanceof FleetUsageError) failUsage(error);
  if (error instanceof FleetCauseError) {
    formatError(error.message, error.hints.length > 0 ? error.hints : undefined);
    process.exit(1);
  }
  const message = error instanceof Error ? error.message : String(error);
  formatError(message);
  process.exit(1);
}
