import type { CodeSketchInvalidReason } from '@workspace/shared/domain/codesketch';
import { describe, expect, test } from 'vitest';

import { BACKEND_ERROR_CODES } from '../../../config/errorCodes';
import { codeSketchErrorCodeFor } from './codesketch';

const reasons: CodeSketchInvalidReason[] = [
  'empty_name',
  'name_too_long',
  'invalid_name',
  'invalid_path',
  'path_too_long',
  'duplicate_path',
  'file_parent',
  'too_many_entries',
  'too_large',
  'null_byte',
];

describe('codeSketchErrorCodeFor', () => {
  test('every reason maps to a registered code', () => {
    for (const reason of reasons) {
      const code = codeSketchErrorCodeFor(reason);
      expect(Object.values(BACKEND_ERROR_CODES)).toContain(code);
    }
  });
  test('too_large and too_many_entries are specific', () => {
    expect(codeSketchErrorCodeFor('too_large')).toBe('CODESKETCH_TOO_LARGE');
    expect(codeSketchErrorCodeFor('too_many_entries')).toBe('CODESKETCH_TOO_MANY_ENTRIES');
    expect(codeSketchErrorCodeFor('duplicate_path')).toBe('CODESKETCH_INVALID');
  });
});
