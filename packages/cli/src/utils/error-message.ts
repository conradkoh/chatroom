/**
 * Pure error-message extraction shared by the CLI and the daemon domain.
 *
 * ConvexError is recognized by its runtime brand and `data` field, so this
 * module imports no Convex, backend, or Node code. `utils/convex-error.ts`
 * re-exports `getErrorMessage` for the rest of the CLI.
 */

const SERVER_ERROR_HINT =
  'This is a generic server error — likely a backend arg-validator rejection or a CLI/backend version mismatch.' +
  ' Verify the CLI and backend are on the same commit (run `pnpm install` and check `git log -1 origin/master`).';

type ConvexErrorLike = Error & { data: unknown };

function isConvexErrorLike(error: unknown): error is ConvexErrorLike {
  return error instanceof Error && error.name === 'ConvexError' && 'data' in error;
}

function formatConvexErrorObject(data: {
  code?: string | undefined;
  message?: string | undefined;
  fields?: string[] | undefined;
}): string {
  const base = data.message ?? data.code ?? JSON.stringify(data);
  if (Array.isArray(data.fields) && data.fields.length > 0) {
    return `${base}\n  offending fields: ${data.fields.join(', ')}`;
  }
  return base;
}

function formatConvexErrorData(data: unknown): string {
  if (typeof data === 'string') return data;

  if (data !== null && typeof data === 'object') {
    return formatConvexErrorObject(
      data as {
        code?: string | undefined;
        message?: string | undefined;
        fields?: string[] | undefined;
      }
    );
  }
  return String(data);
}

function formatServerError(error: Error): string {
  if (error.message.includes('Server Error')) {
    return `${error.message}\n  hint: ${SERVER_ERROR_HINT}`;
  }
  return error.message;
}

/**
 * Extracts a user-friendly error message from a Convex error or generic Error.
 * Prefers structured ConvexError data over the generic Error.message.
 *
 * Handles all ConvexError data types:
 * - String data: `throw new ConvexError('some message')` → returns the string directly
 * - Object data with message: `throw new ConvexError({ code: 'X', message: 'Y' })` → returns Y
 * - Object data with code only: `throw new ConvexError({ code: 'X' })` → returns X
 * - Object data with fields: appends offending fields to the message
 * - Other types: falls back to String(error.data)
 * - Non-ConvexError with "Server Error" message: appends diagnostic hint
 * - Regular Error: returns error.message
 * - Non-Error values: returns String(value)
 */
export function getErrorMessage(error: unknown): string {
  if (isConvexErrorLike(error)) return formatConvexErrorData(error.data);
  if (error instanceof Error) return formatServerError(error);
  return String(error);
}
