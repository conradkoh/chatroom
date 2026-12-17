import { describe, expect, it } from 'vitest';

import {
  chatroomFocusOutlineClassName,
  chatroomIndustrialButtonDestructiveClassName,
  chatroomIndustrialButtonPrimaryClassName,
  chatroomIndustrialButtonSecondaryClassName,
  chatroomIndustrialModalContentClassName,
  chatroomIndustrialOverlayClassName,
} from './industrialDialogStyles';

describe('industrialDialogStyles overlay z-index', () => {
  it('uses z-50 for all dialogs', () => {
    expect(chatroomIndustrialOverlayClassName).toContain('z-50');
    expect(chatroomIndustrialModalContentClassName.join(' ')).toContain('z-50');
  });
});

describe('industrialDialogStyles focus rule', () => {
  it('uses one status-info outline rule for the chatroom family', () => {
    expect(chatroomFocusOutlineClassName.split(/\s+/)).toEqual([
      'focus-visible:outline-2',
      'focus-visible:outline-solid',
      'focus-visible:outline-offset-2',
      'focus-visible:outline-chatroom-status-info',
    ]);
  });

  it('applies the shared focus rule to the chatroom button constants', () => {
    expect(chatroomIndustrialButtonPrimaryClassName).toContain(chatroomFocusOutlineClassName);
    expect(chatroomIndustrialButtonSecondaryClassName).toContain(chatroomFocusOutlineClassName);
    expect(chatroomIndustrialButtonDestructiveClassName).toContain(chatroomFocusOutlineClassName);
  });
});
