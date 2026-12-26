import { URL_VALIDATION_MESSAGES } from './shell-contract';
import type { UrlValidationCode, UrlValidationResult } from './shell-contract';

function invalid(code: UrlValidationCode): UrlValidationResult {
  return { ok: false, code, message: URL_VALIDATION_MESSAGES[code] };
}

export function validateModuleUrl(value: string): UrlValidationResult {
  const trimmed = value.trim();
  if (trimmed === '') return invalid('URL_EMPTY');
  // A literal space is not valid in a URL. Reject it before the URL parser encodes it.
  if (/\s/.test(trimmed)) return invalid('URL_MALFORMED');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return invalid('URL_MALFORMED');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return invalid('URL_SCHEME_UNSUPPORTED');
  }
  if (parsed.hostname === '') return invalid('URL_MALFORMED');
  return { ok: true, url: trimmed };
}

export function originOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : null;
  } catch {
    return null;
  }
}
