import { describe, expect, it } from 'vitest';

import { classifyGatewayResponse } from './classify-failure.js';

const headers = {};

describe('classifyGatewayResponse', () => {
  it('treats 2xx as success', () => {
    expect(classifyGatewayResponse(200, headers, '{}')).toEqual({ kind: 'success' });
    expect(classifyGatewayResponse(204, headers, '')).toEqual({ kind: 'success' });
  });

  it('classifies 401 as auth', () => {
    expect(classifyGatewayResponse(401, headers, '{"error":"invalid"}')).toMatchObject({
      kind: 'connection_failure',
      failureKind: 'auth',
    });
  });

  it('classifies 402 and quota markers as quota', () => {
    expect(classifyGatewayResponse(402, headers, 'insufficient credits')).toMatchObject({
      kind: 'connection_failure',
      failureKind: 'quota',
    });
    for (const body of [
      '{"error":{"type":"GoUsageLimitError","limitName":"weekly"}}',
      '{"error":{"type":"EntitlementError","message":"OpenCode Go subscription required."}}',
      '{"error":{"type":"FreeUsageLimitError"}}',
      '{"error":{"type":"BudgetLimitError"}}',
      '{"error":{"code":"insufficient_quota"}}',
      '{"error":{"code":"usage_not_included"}}',
      '{"error":{"code":"billing_error"}}',
      '{"error":{"code":"creditlimitexceeded"}}',
      '{"error":{"message":"Quota exceeded for this plan"}}',
      '{"error":{"message":"usage limit reached"}}',
    ]) {
      expect(classifyGatewayResponse(429, headers, body)).toMatchObject({
        kind: 'connection_failure',
        failureKind: 'quota',
      });
    }
  });

  it('classifies 403 entitlement as quota, 403 auth markers as auth, plain 403 as client error', () => {
    expect(
      classifyGatewayResponse(
        403,
        headers,
        '{"type":"error","error":{"type":"EntitlementError","message":"OpenCode Go subscription required."}}'
      )
    ).toMatchObject({ kind: 'connection_failure', failureKind: 'quota' });
    expect(classifyGatewayResponse(403, headers, '{"type":"FreeUsageLimitError"}')).toMatchObject({
      kind: 'connection_failure',
      failureKind: 'quota',
    });
    expect(classifyGatewayResponse(403, headers, '{"error":"permission_denied"}')).toMatchObject({
      kind: 'connection_failure',
      failureKind: 'auth',
    });
    expect(classifyGatewayResponse(403, headers, '{"error":"forbidden"}')).toEqual({
      kind: 'client_error',
    });
  });

  it('classifies plain 429 as rate_limit', () => {
    expect(classifyGatewayResponse(429, headers, '{"error":"too many requests"}')).toMatchObject({
      kind: 'connection_failure',
      failureKind: 'rate_limit',
    });
  });

  it('classifies 408, 409, and 5xx as overload', () => {
    for (const status of [408, 409, 500, 502, 503, 504]) {
      expect(classifyGatewayResponse(status, headers, 'upstream failed')).toMatchObject({
        kind: 'connection_failure',
        failureKind: 'overload',
      });
    }
  });

  it('classifies 400 with an invalid key marker as auth and other 400s as client errors', () => {
    expect(
      classifyGatewayResponse(400, headers, '{"error":{"message":"Incorrect API key provided"}}')
    ).toMatchObject({ kind: 'connection_failure', failureKind: 'auth' });
    expect(
      classifyGatewayResponse(400, headers, '{"error":{"code":"invalid_api_key"}}')
    ).toMatchObject({ kind: 'connection_failure', failureKind: 'auth' });
    expect(classifyGatewayResponse(400, headers, '{"error":"invalid request"}')).toEqual({
      kind: 'client_error',
    });
  });

  it('passes through non-connection client statuses without failover', () => {
    for (const status of [404, 413, 422]) {
      expect(classifyGatewayResponse(status, headers, '{"error":"bad request"}')).toEqual({
        kind: 'client_error',
      });
    }
  });
});
