import type { FieldValidationDetails } from './types.js';

export type AIGatewayErrorCode = 'validation_error' | 'not_found' | 'internal_error';

/** Error with an AppError-compatible code and typed validation details. */
export class AIGatewayError extends Error {
  readonly code: AIGatewayErrorCode;
  readonly details?: FieldValidationDetails;

  constructor(code: AIGatewayErrorCode, message: string, details?: FieldValidationDetails) {
    super(message);
    this.name = 'AIGatewayError';
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}
