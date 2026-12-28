/**
 * File Attachment entity — unit tests
 *
 * Guards the Convex status validator against drift from its Zod enum.
 */

import { describe, expect, test } from 'vitest';

import { fileAttachmentStatusSchema, fileAttachmentStatusValidator } from './file-attachment';

describe('fileAttachmentStatusValidator', () => {
  test('members stay in sync with the status enum options', () => {
    const members = fileAttachmentStatusValidator.members as readonly { value: string }[];
    expect(members).toHaveLength(fileAttachmentStatusSchema.options.length);
    fileAttachmentStatusSchema.options.forEach((option, index) => {
      expect(members[index]?.value).toBe(option);
    });
  });
});
