import { describe, expect, it } from 'vitest';

import { originOf, validateModuleUrl } from './module-url';
import { URL_VALIDATION_MESSAGES } from './shell-contract';

describe('validateModuleUrl', () => {
  it('accepts http and https URLs and returns the trimmed value', () => {
    expect(validateModuleUrl('  http://localhost:3000  ')).toEqual({
      ok: true,
      url: 'http://localhost:3000',
    });
    expect(validateModuleUrl('https://chat.example.com/path?x=1')).toEqual({
      ok: true,
      url: 'https://chat.example.com/path?x=1',
    });
  });

  it.each(['', '   '])('rejects the empty value %j with URL_EMPTY', (value) => {
    expect(validateModuleUrl(value)).toEqual({
      ok: false,
      code: 'URL_EMPTY',
      message: URL_VALIDATION_MESSAGES.URL_EMPTY,
    });
  });

  it.each(['localhost:3000', 'file:///tmp/x', 'javascript:alert(1)', 'ftp://example.com'])(
    'rejects the non-http(s) value %j with URL_SCHEME_UNSUPPORTED',
    (value) => {
      expect(validateModuleUrl(value)).toEqual({
        ok: false,
        code: 'URL_SCHEME_UNSUPPORTED',
        message: URL_VALIDATION_MESSAGES.URL_SCHEME_UNSUPPORTED,
      });
    }
  );

  it.each(['http://', 'http://localhost:3000/a b', '::::'])(
    'rejects the malformed value %j with URL_MALFORMED',
    (value) => {
      expect(validateModuleUrl(value)).toEqual({
        ok: false,
        code: 'URL_MALFORMED',
        message: URL_VALIDATION_MESSAGES.URL_MALFORMED,
      });
    }
  );
});

describe('originOf', () => {
  it('returns distinct origins for distinct ports', () => {
    expect(originOf('http://localhost:3000')).toBe('http://localhost:3000');
    expect(originOf('http://localhost:4000/x')).toBe('http://localhost:4000');
    expect(originOf('http://localhost:3000')).not.toBe(originOf('http://localhost:4000'));
  });

  it('returns null for non-http(s) and invalid values', () => {
    expect(originOf('file:///x')).toBeNull();
    expect(originOf('not a url')).toBeNull();
  });
});
