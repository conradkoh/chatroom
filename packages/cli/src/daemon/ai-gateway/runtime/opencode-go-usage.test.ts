import type { IncomingHttpHeaders } from 'node:http';

import { describe, expect, it } from 'vitest';

import { classifyOpencodeGoUsage, parseOpencodeGoUsageBody } from './opencode-go-usage.js';
import type { UpstreamUsageProbe } from './upstream.js';

const headers: IncomingHttpHeaders = {};

function response(status: number, bodyText = ''): UpstreamUsageProbe {
  return { kind: 'response', status, headers, bodyText };
}

function classify(probe: UpstreamUsageProbe, timeoutMs = 5000) {
  return classifyOpencodeGoUsage({ probe, timeoutMs });
}

describe('parseOpencodeGoUsageBody', () => {
  it('returns rolling, weekly, and monthly meters in order with status, percent, and resetsAt', () => {
    const body = JSON.stringify({
      usage: {
        monthly: { status: 'ok', percent: 50, resetsAt: '2026-12-01T00:00:00.000Z' },
        rolling: { status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
        weekly: { status: 'rate-limited', percent: 100, resetsAt: '2026-11-23T00:00:00.000Z' },
      },
    });
    expect(parseOpencodeGoUsageBody(body)).toEqual([
      { name: 'rolling', status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
      {
        name: 'weekly',
        status: 'rate-limited',
        percent: 100,
        resetsAt: '2026-11-23T00:00:00.000Z',
      },
      { name: 'monthly', status: 'ok', percent: 50, resetsAt: '2026-12-01T00:00:00.000Z' },
    ]);
  });

  it('keeps unknown meters after the known names, sanitizes names, and normalizes reset timestamps', () => {
    const resetSeconds = Date.parse('2026-01-01T00:10:00.000Z') / 1000;
    const resetMillis = Date.parse('2026-01-01T00:20:00.000Z');
    const body = JSON.stringify({
      'monthly meter!': { status: 'ok', resets_at: resetSeconds },
      burst: { percent: 12 },
      rolling: { status: 'ok' },
      daily: { resetsAt: resetMillis, status: 'ok!' },
    });
    expect(parseOpencodeGoUsageBody(body)).toEqual([
      { name: 'rolling', status: 'ok' },
      { name: 'monthlymeter', status: 'ok', resetsAt: '2026-01-01T00:10:00.000Z' },
      { name: 'burst', percent: 12 },
      { name: 'daily', status: 'ok', resetsAt: '2026-01-01T00:20:00.000Z' },
    ]);
  });

  it('omits missing fields, drops duplicate sanitized names, and ignores entries with no recognized field', () => {
    const body = JSON.stringify({
      usage: {
        rolling: { status: 'ok' },
        'rolling!': { percent: 99 },
        weekly: { status: 'rate-limited' },
        empty: { status: 12 },
        broken: { percent: 'x', resetsAt: 'not-a-date' },
        resetOnly: { resetsAt: '2026-01-02T00:00:00.000Z' },
      },
    });
    expect(parseOpencodeGoUsageBody(body)).toEqual([
      { name: 'rolling', status: 'ok' },
      { name: 'weekly', status: 'rate-limited' },
      { name: 'resetOnly', resetsAt: '2026-01-02T00:00:00.000Z' },
    ]);
  });

  it('drops out-of-range timestamps and unusable status tokens without throwing', () => {
    const body = `{
      "usage": {
        "rolling": { "status": "ok", "resetsAt": 1e300 },
        "weekly": { "percent": 1e400 },
        "monthly": { "status": "!!!", "resetsAt": 1e400 }
      }
    }`;
    expect(parseOpencodeGoUsageBody(body)).toEqual([{ name: 'rolling', status: 'ok' }]);
    expect(parseOpencodeGoUsageBody('{"usage":{"rolling":{"resetsAt":1e300}}}')).toBeUndefined();
  });

  it('reads top-level meters when usage is absent', () => {
    expect(
      parseOpencodeGoUsageBody(JSON.stringify({ rolling: { status: 'ok', percent: 5 } }))
    ).toEqual([{ name: 'rolling', status: 'ok', percent: 5 }]);
  });

  it('returns undefined for unusable bodies', () => {
    expect(parseOpencodeGoUsageBody('not-json')).toBeUndefined();
    expect(parseOpencodeGoUsageBody('123')).toBeUndefined();
    expect(parseOpencodeGoUsageBody('null')).toBeUndefined();
    expect(parseOpencodeGoUsageBody('[]')).toBeUndefined();
    expect(parseOpencodeGoUsageBody('{"usage":[]}')).toBeUndefined();
    expect(parseOpencodeGoUsageBody('{"usage":{"rolling":"ok"}}')).toBeUndefined();
    expect(parseOpencodeGoUsageBody('{"usage":{}}')).toBeUndefined();
  });
});

describe('classifyOpencodeGoUsage', () => {
  it('returns an ok outcome with meters and the HTTP status for a 2xx body', () => {
    const body = JSON.stringify({
      usage: {
        rolling: { status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
        weekly: { status: 'rate-limited', percent: 100 },
      },
    });
    expect(classify(response(200, body))).toEqual({
      kind: 'ok',
      httpStatus: 200,
      meters: [
        { name: 'rolling', status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
        { name: 'weekly', status: 'rate-limited', percent: 100 },
      ],
    });
  });

  it('maps 401 to invalid_key and 403 to not_covered for every body', () => {
    expect(classify(response(401, '{"error":"invalid api key"}'))).toEqual({
      kind: 'invalid_key',
      httpStatus: 401,
      reason: 'Invalid API key (HTTP 401)',
    });
    for (const body of [
      '{"type":"error","error":{"type":"EntitlementError","message":"OpenCode Go subscription required."}}',
      '{"error":{"type":"GoUsageLimitError"}}',
      '{"error":{"type":"FreeUsageLimitError"}}',
      '{"error":{"message":"Quota exceeded for weekly usage"}}',
      '{"error":"forbidden"}',
      '',
    ]) {
      expect(classify(response(403, body))).toEqual({
        kind: 'not_covered',
        httpStatus: 403,
        reason: 'Key is not covered by OpenCode Go (HTTP 403)',
      });
    }
  });

  it('maps 429, 408, 409, 5xx, and other statuses to unavailable reasons', () => {
    expect(classify(response(429, 'slow down'))).toEqual({
      kind: 'unavailable',
      httpStatus: 429,
      reason: 'Rate limited (HTTP 429)',
    });
    for (const status of [408, 409, 500, 502, 503]) {
      expect(classify(response(status, 'secret-body'))).toEqual({
        kind: 'unavailable',
        httpStatus: status,
        reason: `Upstream error (HTTP ${status})`,
      });
    }
    for (const status of [400, 404, 418, 302]) {
      expect(classify(response(status, 'secret-body'))).toEqual({
        kind: 'unavailable',
        httpStatus: status,
        reason: `Unexpected response (HTTP ${status})`,
      });
    }
  });

  it('maps malformed 2xx bodies to Malformed usage response', () => {
    for (const body of ['not-json', '[]', '123', '{"usage":{}}', '{"usage":{"rolling":"ok"}}']) {
      expect(classify(response(200, body))).toEqual({
        kind: 'unavailable',
        httpStatus: 200,
        reason: 'Malformed usage response',
      });
    }
  });

  it('maps timeout, network errors, and aborts', () => {
    expect(classify({ kind: 'timeout' }, 30)).toEqual({
      kind: 'unavailable',
      reason: 'Timed out after 30 ms',
    });
    expect(classify({ kind: 'network_error', code: 'ECONNREFUSED' })).toEqual({
      kind: 'unavailable',
      reason: 'Network error (ECONNREFUSED)',
    });
    expect(classify({ kind: 'network_error' })).toEqual({
      kind: 'unavailable',
      reason: 'Network error',
    });
    expect(classify({ kind: 'aborted' })).toEqual({ kind: 'aborted' });
  });

  it('never includes the upstream body or key in any outcome', () => {
    const secret = 'secret-body-value-12345';
    const outcomes = [
      classify(response(200, '{"usage":{"rolling":{"status":"ok"}}}')),
      classify(response(200, `not-json ${secret}`)),
      classify(response(401, `{"error":"${secret}"}`)),
      classify(response(403, `{"error":"${secret}"}`)),
      classify(response(429, `{"error":"${secret}"}`)),
      classify(response(500, secret)),
      classify({ kind: 'network_error', code: 'ECONNRESET' }),
    ];
    for (const outcome of outcomes) {
      expect(JSON.stringify(outcome)).not.toContain(secret);
    }
  });
});
