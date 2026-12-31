import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { MessageAttachmentChips } from './MessageAttachmentChips';
import { countMessageAttachments } from './messageAttachmentUtils';
import type { Message } from '../../types/message';

describe('MessageAttachmentChips', () => {
  it('renders snippet chip with file basename in view mode', () => {
    render(
      <MessageAttachmentChips
        message={{
          _id: 'm1',
          type: 'message',
          senderRole: 'user',
          content: 'hello',
          _creationTime: 1,
          attachedSnippets: [
            {
              reference: 'attachment-reference-001',
              fileSource: './windsurfrules',
              selectedContent: '# Shadcn',
            },
          ],
        }}
      />
    );

    expect(screen.getByText('windsurfrules')).toBeInTheDocument();
  });

  it('renders codesketch view chip with name, file count and chars, no remove button', () => {
    const message: Message = {
      _id: 'm2',
      type: 'message',
      senderRole: 'user',
      content: 'hello',
      _creationTime: 1,
      attachedCodesketches: [
        {
          name: 'Auth redesign',
          files: [
            { path: 'src/auth/login.ts', content: 'export function login() {}' },
            { path: 'src/auth/session.ts', content: 'x' },
          ],
        },
      ],
    };
    render(<MessageAttachmentChips message={message} />);
    expect(screen.getByText(/Auth redesign · 2 files/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove attachment' })).toBeNull();
    expect(countMessageAttachments(message)).toBe(1);
  });

  it('returns null when no attachments', () => {
    const message: Message = {
      _id: 'm1',
      type: 'message',
      senderRole: 'user',
      content: 'hello',
      _creationTime: 1,
    };

    const { container } = render(<MessageAttachmentChips message={message} />);
    expect(container.firstChild).toBeNull();
  });
});
