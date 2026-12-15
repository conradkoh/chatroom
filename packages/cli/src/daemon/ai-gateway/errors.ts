import type { FieldValidationDetails } from './types.js';

export type AiGatewayErrorCode = 'validation_error' | 'not_found' | 'internal_error';

/** Error with an AppError-compatible code and typed validation details. */
export class AiGatewayError extends Error {
  readonly code: AiGatewayErrorCode;
  readonly details?: FieldValidationDetails;

  constructor(code: AiGatewayErrorCode, message: string, details?: FieldValidationDetails) {
    super(message);
    this.name = 'AiGatewayError';
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}
