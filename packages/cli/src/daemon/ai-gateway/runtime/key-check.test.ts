import type { IncomingHttpHeaders } from 'node:http';

import { describe, expect, it } from 'vitest';

import { classifyKeyCheck } from './key-check.js';
import type { UpstreamUsageProbe } from './upstream.js';

const headers: IncomingHttpHeaders = {};

function response(status: number, bodyText = ''): UpstreamUsageProbe {
  return { kind: 'response', status, headers, bodyText };
}

function classify(probe: UpstreamUsageProbe, timeoutMs = 5000) {
  return classifyKeyCheck({ probe, timeoutMs, now: Date.parse('2026-01-01T00:00:00.000Z') });
}

describe('classifyKeyCheck', () => {
  it('classifies a 2xx usage response with healthy meters as valid', () => {
    expect(
      classify(
        response(
          200,
          JSON.stringify({
            usage: {
              rolling: { status: 'ok', percent: 12 },
              weekly: { status: 'ok' },
              monthly: { status: 'ok' },
            },
          })
        )
      )
    ).toEqual({ status: 'valid', httpStatus: 200, reason: 'Key accepted' });
  });

  it('keeps a malformed 2xx body valid without including body text', () => {
    const result = classify(response(204, 'not-json secret-body-value'));
    expect(result).toEqual({ status: 'valid', httpStatus: 204, reason: 'Key accepted' });
    expect(JSON.stringify(result)).not.toContain('secret-body-value');
  });

  it('classifies a 2xx response with a rate-limited meter as rate_limited with reset time', () => {
    const resetsAt = '2026-01-01T00:05:00.000Z';
    const result = classify(
      response(
        200,
        JSON.stringify({
          usage: {
            rolling: { status: 'rate-limited', resetsAt },
            weekly: { status: 'ok' },
          },
        })
      )
    );
    expect(result).toEqual({
      status: 'rate_limited',
      httpStatus: 200,
      reason: `Usage limit reached on rolling (resets at ${resetsAt})`,
    });
  });

  it('classifies a 2xx response with a 100 percent meter as rate_limited', () => {
    expect(
      classify(
        response(
          200,
          JSON.stringify({
            usage: { weekly: { status: 'ok', percent: 100 } },
          })
        )
      )
    ).toEqual({
      status: 'rate_limited',
      httpStatus: 200,
      reason: 'Usage limit reached on weekly',
    });
  });

  it('reads top-level usage meters, sanitizes meter names, and handles numeric resets', () => {
    const resetSeconds = Date.parse('2026-01-01T00:10:00.000Z') / 1000;
    const result = classify(
      response(
        200,
        JSON.stringify({
          'monthly meter!': { status: 'rate-limited', resets_at: resetSeconds },
        })
      )
    );
    expect(result?.status).toBe('rate_limited');
    expect(result?.reason).toContain('monthlymeter');
    expect(result?.reason).not.toContain('!');
    expect(result?.reason).toContain('2026-01-01T00:10:00.000Z');
  });

  it('classifies 401 as invalid and 402/429 as rate_limited', () => {
    expect(classify(response(401, '{"error":"invalid api key"}'))).toEqual({
      status: 'invalid',
      httpStatus: 401,
      reason: 'Invalid API key (HTTP 401)',
    });
    expect(classify(response(402, '{"error":"credits"}'))).toEqual({
      status: 'rate_limited',
      httpStatus: 402,
      reason: 'Credits or usage limit reached (HTTP 402)',
    });
    expect(classify(response(429, '{"error":"slow down"}'))).toEqual({
      status: 'rate_limited',
      httpStatus: 429,
      reason: 'Rate limited (HTTP 429)',
    });
  });

  it('separates 403 entitlement and auth rejections from 403 usage limits', () => {
    expect(
      classify(
        response(
          403,
          '{"type":"error","error":{"type":"EntitlementError","message":"OpenCode Go subscription required."}}'
        )
      )
    ).toEqual({ status: 'invalid', httpStatus: 403, reason: 'Key rejected (HTTP 403)' });
    for (const body of [
      '{"error":{"type":"GoUsageLimitError"}}',
      '{"error":{"type":"FreeUsageLimitError"}}',
      '{"error":{"type":"BudgetLimitError"}}',
      '{"error":{"message":"Quota exceeded for weekly usage"}}',
      '{"error":{"message":"usage limit reached"}}',
    ]) {
      expect(classify(response(403, body))).toEqual({
        status: 'rate_limited',
        httpStatus: 403,
        reason: 'Usage limit reached (HTTP 403)',
      });
    }
    expect(classify(response(403, '{"error":"permission_denied"}'))).toEqual({
      status: 'invalid',
      httpStatus: 403,
      reason: 'Key rejected (HTTP 403)',
    });
    expect(classify(response(403, '{"error":"forbidden"}'))).toEqual({
      status: 'invalid',
      httpStatus: 403,
      reason: 'Key rejected (HTTP 403)',
    });
    expect(
      classify(response(403, '{"error":"invalid api key; usage limit reached secret-text"}'))
    ).toEqual({ status: 'invalid', httpStatus: 403, reason: 'Key rejected (HTTP 403)' });
  });

  it('classifies 400 auth markers as invalid and other 400 or 4xx as could_not_verify', () => {
    expect(
      classify(response(400, '{"error":{"message":"Incorrect API key provided secret-body"}}'))
    ).toEqual({
      status: 'invalid',
      httpStatus: 400,
      reason: 'Invalid API key (HTTP 400)',
    });
    expect(classify(response(400, '{"error":{"message":"invalid request secret-body"}}'))).toEqual({
      status: 'could_not_verify',
      httpStatus: 400,
      reason: 'Unexpected response (HTTP 400)',
    });
    expect(classify(response(404, 'secret-body'))).toEqual({
      status: 'could_not_verify',
      httpStatus: 404,
      reason: 'Unexpected response (HTTP 404)',
    });
  });

  it('classifies 408, 409, and 5xx responses as could_not_verify upstream errors', () => {
    for (const status of [408, 409, 500, 502, 503]) {
      expect(classify(response(status, 'upstream failed'))).toEqual({
        status: 'could_not_verify',
        httpStatus: status,
        reason: `Upstream error (HTTP ${status})`,
      });
    }
  });

  it('classifies timeout and network probe failures as could_not_verify', () => {
    expect(classify({ kind: 'timeout' }, 5000)).toEqual({
      status: 'could_not_verify',
      reason: 'Timed out after 5000 ms',
    });
    expect(classify({ kind: 'network_error', code: 'ECONNREFUSED' })).toEqual({
      status: 'could_not_verify',
      reason: 'Network error (ECONNREFUSED)',
    });
    expect(classify({ kind: 'network_error' })).toEqual({
      status: 'could_not_verify',
      reason: 'Network error',
    });
  });

  it('returns null for an aborted probe', () => {
    expect(classify({ kind: 'aborted' })).toBeNull();
  });

  it('never includes raw body text in any reason', () => {
    const secret = 'secret-body-value-12345';
    const results = [
      classify(response(200, `{"usage":{"rolling":{"status":"ok"}}}`)),
      classify(response(403, `{"error":"forbidden ${secret}"}`)),
      classify(response(400, `{"error":"bad ${secret}"}`)),
      classify(response(500, secret)),
      classify({ kind: 'network_error', code: 'ECONNRESET' }),
    ];
    for (const result of results) {
      expect(JSON.stringify(result)).not.toContain(secret);
    }
  });
});
