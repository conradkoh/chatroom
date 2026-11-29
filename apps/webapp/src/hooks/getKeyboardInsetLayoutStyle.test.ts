import { describe, expect, it } from 'vitest';

import { getKeyboardInsetLayoutStyle } from './getKeyboardInsetLayoutStyle';

describe('getKeyboardInsetLayoutStyle', () => {
  it('returns empty object when inset is zero', () => {
    expect(getKeyboardInsetLayoutStyle(0)).toEqual({});
  });

  it('returns empty object when inset is negative', () => {
    expect(getKeyboardInsetLayoutStyle(-40)).toEqual({});
  });

  it('reserves the inset as bottom padding on the layout owner', () => {
    expect(getKeyboardInsetLayoutStyle(280)).toEqual({ paddingBottom: '280px' });
  });
});
