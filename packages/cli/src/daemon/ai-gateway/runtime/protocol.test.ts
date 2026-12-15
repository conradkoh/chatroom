import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { parseProxyRequest, sanitizeUpstreamRequestHeaders } from './protocol.js';

const jsonHeaders = { 'content-type': 'application/json' };

function parse(
  urlPath: string,
  body: unknown,
  headers: Record<string, string | string[] | undefined> = jsonHeaders
) {
  return parseProxyRequest({
    method: 'POST',
    urlPath,
    headers,
    body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
  });
}

describe('parseProxyRequest routes', () => {
  it.each([
    ['/openai/v1/chat/completions', 'openai-chat', '/openai/v1/chat/completions'],
    ['/chat/completions', 'openai-chat', '/openai/v1/chat/completions'],
    ['/v1/chat/completions', 'openai-chat', '/openai/v1/chat/completions'],
    ['/openai/v1/responses', 'openai-responses', '/openai/v1/responses'],
    ['/responses', 'openai-responses', '/openai/v1/responses'],
    ['/v1/responses', 'openai-responses', '/openai/v1/responses'],
    ['/anthropic/v1/messages', 'anthropic-messages', '/anthropic/v1/messages'],
    ['/messages', 'anthropic-messages', '/anthropic/v1/messages'],
    ['/v1/messages', 'anthropic-messages', '/anthropic/v1/messages'],
  ])('maps %s to %s', (inbound, dialect, upstreamPath) => {
    const result = parse(inbound, { model: 'deepseek-v4.1-flash' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.dialect).toBe(dialect);
    expect(result.value.upstreamPath).toBe(upstreamPath);
  });

  it('maps Gemini canonical and bare paths and preserves the query string', () => {
    const canonical = parse(
      '/google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse',
      '{"contents":[]}'
    );
    expect(canonical.ok).toBe(true);
    if (!canonical.ok) return;
    expect(canonical.value.dialect).toBe('google-generative');
    expect(canonical.value.model).toBe('gemini-4-argon');
    expect(canonical.value.upstreamPath).toBe(
      '/google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse'
    );

    const bare = parse('/models/gemini-4-argon:generateContent', '{"contents":[]}');
    expect(bare.ok).toBe(true);
    if (!bare.ok) return;
    expect(bare.value.upstreamPath).toBe('/google/v1beta/models/gemini-4-argon:generateContent');

    const v1beta = parse('/v1beta/models/gemini-4-argon:generateContent', '{"contents":[]}');
    expect(v1beta.ok).toBe(true);
    if (!v1beta.ok) return;
    expect(v1beta.value.upstreamPath).toBe('/google/v1beta/models/gemini-4-argon:generateContent');
  });

  it('strips the gateway provider prefix from Gemini model paths', () => {
    const canonical = parse(
      '/google/v1beta/models/chatroom-local-ai-gateway/gemini-4-argon:generateContent',
      '{"contents":[]}'
    );
    expect(canonical.ok).toBe(true);
    if (!canonical.ok) return;
    expect(canonical.value.dialect).toBe('google-generative');
    expect(canonical.value.model).toBe('gemini-4-argon');
    expect(canonical.value.upstreamPath).toBe(
      '/google/v1beta/models/gemini-4-argon:generateContent'
    );

    const bare = parse(
      '/models/Chatroom-Local-AI-Gateway/gemini-4-argon:streamGenerateContent?alt=sse',
      '{"contents":[]}'
    );
    expect(bare.ok).toBe(true);
    if (!bare.ok) return;
    expect(bare.value.upstreamPath).toBe(
      '/google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse'
    );
  });

  it('preserves query strings on JSON routes', () => {
    const result = parse('/v1/chat/completions?foo=bar', { model: 'deepseek-v4.1-flash' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.upstreamPath).toBe('/openai/v1/chat/completions?foo=bar');
  });

  it('rejects non-POST methods and unknown paths with 404 not_found', () => {
    expect(
      parseProxyRequest({
        method: 'GET',
        urlPath: '/openai/v1/chat/completions',
        headers: {},
        body: Buffer.alloc(0),
      })
    ).toEqual({ ok: false, status: 404, error: { error: 'not_found' } });

    expect(parse('/v1/unknown', { model: 'deepseek-v4.1-flash' })).toEqual({
      ok: false,
      status: 404,
      error: { error: 'not_found' },
    });
    expect(parse('/models/gemini-4-argon:countTokens', '{}')).toEqual({
      ok: false,
      status: 404,
      error: { error: 'not_found' },
    });
  });

  it('rejects Gemini model path segments that could escape the upstream route', () => {
    for (const path of [
      '/models/../../../../other:generateContent',
      '/v1beta/models/%2e%2e%2fevil:generateContent',
      '/models/%2e%2e:generateContent',
      '/models/..:generateContent',
      '/models/gemini\\..\\evil:generateContent',
      '/models/chatroom-local-ai-gateway/../../other:generateContent',
    ]) {
      expect(parse(path, '{"contents":[]}'), path).toEqual({
        ok: false,
        status: 404,
        error: { error: 'not_found' },
      });
    }

    const encoded = parse('/models/gemini%2D4:generateContent', '{"contents":[]}');
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;
    expect(encoded.value.upstreamPath).toBe('/google/v1beta/models/gemini-4:generateContent');
  });

  it('rejects a missing or invalid model with 400 invalid_request', () => {
    const expected = {
      ok: false,
      status: 400,
      error: {
        error: { message: 'AI Gateway: model is missing or invalid', type: 'invalid_request' },
      },
    };
    expect(parse('/v1/chat/completions', {})).toEqual(expected);
    expect(parse('/v1/chat/completions', { model: 42 })).toEqual(expected);
    expect(parse('/v1/chat/completions', 'not json')).toEqual(expected);
    expect(parse('/v1/chat/completions', { model: '   ' })).toEqual(expected);
  });

  it('accepts a bare base model id for gateway routing', () => {
    const result = parse('/v1/chat/completions', { model: 'deepseek-v4.1-flash' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.model).toBe('deepseek-v4.1-flash');
  });

  it('strips the gateway provider prefix and variant tag while forwarding raw bytes', () => {
    const rawBody = Buffer.from(
      JSON.stringify({
        model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash[variant=max]',
        stream: true,
      })
    );
    const result = parseProxyRequest({
      method: 'POST',
      urlPath: '/v1/chat/completions',
      headers: jsonHeaders,
      body: rawBody,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.model).toBe('deepseek-v4.1-flash');
    expect(result.value.body.equals(rawBody)).toBe(true);
  });

  it('rejects opencode-go and other provider-prefixed wire model ids with 400 gateway_provider_mismatch', () => {
    const expected = {
      ok: false,
      status: 400,
      error: {
        error: {
          type: 'gateway_provider_mismatch',
          message: 'AI Gateway routes only chatroom-local-ai-gateway models.',
        },
      },
    };
    expect(parse('/v1/chat/completions', { model: 'opencode-go/deepseek-v4.1-flash' })).toEqual(
      expected
    );
    expect(
      parse('/v1/chat/completions', { model: 'opencode-go/deepseek-v4.1-flash[variant=max]' })
    ).toEqual(expected);
    expect(parse('/v1/chat/completions', { model: 'openai/gpt-4o' })).toEqual(expected);
    expect(
      parse('/v1/chat/completions', { model: 'chatroom-local-ai-gateway/opencode-go/model' })
    ).toEqual(expected);
  });
});

describe('parseProxyRequest session extraction', () => {
  const expectedHash = (value: string) => createHash('sha256').update(value).digest('hex');

  it('uses session headers in documented priority order, case-insensitively', () => {
    const result = parse(
      '/v1/chat/completions',
      { model: 'deepseek-v4.1-flash' },
      {
        ...jsonHeaders,
        'X-Session-Id': 'body-session',
        'x-session-affinity': 'affinity-1',
        'X-OpenCode-Session-Id': 'opencode-session-id',
        'X-OpenCode-Session': '  primary-session  ',
      }
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.sessionKey).toBe(expectedHash('primary-session'));
  });

  it('falls through header names to body session_id, metadata.session_id, then prompt_cache_key', () => {
    const fromBody = parse(
      '/v1/chat/completions',
      { model: 'deepseek-v4.1-flash', session_id: ' body-id ' },
      { ...jsonHeaders, 'x-session-id': '   ' }
    );
    expect(fromBody.ok).toBe(true);
    if (fromBody.ok) expect(fromBody.value.sessionKey).toBe(expectedHash('body-id'));

    const fromMetadata = parse('/v1/chat/completions', {
      model: 'deepseek-v4.1-flash',
      metadata: { session_id: 'meta-id' },
    });
    expect(fromMetadata.ok).toBe(true);
    if (fromMetadata.ok) expect(fromMetadata.value.sessionKey).toBe(expectedHash('meta-id'));

    const fromCacheKey = parse('/v1/chat/completions', {
      model: 'deepseek-v4.1-flash',
      prompt_cache_key: 'cache-key',
    });
    expect(fromCacheKey.ok).toBe(true);
    if (fromCacheKey.ok) expect(fromCacheKey.value.sessionKey).toBe(expectedHash('cache-key'));
  });

  it('uses Pi session headers before body keys', () => {
    const viaRequestId = parse(
      '/v1/chat/completions',
      { model: 'deepseek-v4.1-flash' },
      { ...jsonHeaders, 'x-client-request-id': 'pi-request-1' }
    );
    expect(viaRequestId.ok).toBe(true);
    if (viaRequestId.ok) {
      expect(viaRequestId.value.sessionKey).toBe(expectedHash('pi-request-1'));
    }

    const viaSessionId = parse(
      '/v1/chat/completions',
      { model: 'deepseek-v4.1-flash' },
      { ...jsonHeaders, 'session-id': 'pi-session-9' }
    );
    expect(viaSessionId.ok).toBe(true);
    if (viaSessionId.ok) {
      expect(viaSessionId.value.sessionKey).toBe(expectedHash('pi-session-9'));
    }

    const viaAffinity = parse(
      '/v1/chat/completions',
      { model: 'deepseek-v4.1-flash' },
      { ...jsonHeaders, 'x-session-affinity': 'pi-affinity-2' }
    );
    expect(viaAffinity.ok).toBe(true);
    if (viaAffinity.ok) {
      expect(viaAffinity.value.sessionKey).toBe(expectedHash('pi-affinity-2'));
    }
  });

  it('leaves sessionKey undefined when no session value exists', () => {
    const result = parse('/v1/chat/completions', { model: 'deepseek-v4.1-flash' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.sessionKey).toBeUndefined();
  });
});

describe('sanitizeUpstreamRequestHeaders', () => {
  const headers = {
    host: '127.0.0.1:1234',
    'content-length': '20',
    connection: 'keep-alive, x-custom-hop',
    'keep-alive': 'timeout=5',
    'x-custom-hop': 'drop-me',
    'x-chatroom-gateway-token': 'legacy-gateway-token',
    authorization: 'Bearer caller-key',
    'x-api-key': 'caller-anthropic',
    'x-goog-api-key': 'caller-google',
    'api-key': 'caller-azure',
    'content-type': 'application/json',
    accept: 'text/event-stream',
    'user-agent': 'OpenCode/2.5.1',
    'x-opencode-session': 'sess-1',
    'x-opencode-project': 'proj',
    'prompt-cache-header': 'keep',
  };

  it('replaces all credential headers with the selected connection key and strips the legacy gateway token header', () => {
    const sanitized = sanitizeUpstreamRequestHeaders(headers, 'stored-key');
    expect(sanitized).toEqual({
      authorization: 'Bearer stored-key',
      'content-type': 'application/json',
      accept: 'text/event-stream',
      'user-agent': 'OpenCode/2.5.1',
      'x-opencode-session': 'sess-1',
      'x-opencode-project': 'proj',
      'prompt-cache-header': 'keep',
    });
    expect(sanitized['x-chatroom-gateway-token']).toBeUndefined();
  });
});
