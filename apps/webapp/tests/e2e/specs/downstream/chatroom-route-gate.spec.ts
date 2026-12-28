import { api } from '@workspace/backend/convex/_generated/api';
import { ConvexHttpClient } from 'convex/browser';

import { expect, test } from '../../fixtures/downstream.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM } from '../../support/tags';
import { readSessionId } from '../../support/wizard-seed';

/**
 * A chatroom link can outlive its deployment. The raw `?id=` value then decodes
 * to another local table. The route gate must answer not-found before any typed
 * chatroom query receives the value, so the browser shows one clear state and no
 * ArgumentValidationError cascade.
 */
const TABLE_MISMATCH = /ArgumentValidationError|does not match the table name/;

test.describe('Chatroom route gate', { tag: [TAG_DOWNSTREAM] }, () => {
  // The cold dev boot compiles the login route during the auth fixture.
  test.describe.configure({ timeout: 120_000 });

  test('shows not found for an id from another table without a query cascade', async ({
    authenticatedPage: page,
  }) => {
    const sessionId = await readSessionId(page);
    const client = new ConvexHttpClient(getConvexUrl());
    const chatroomId = await client.mutation(api.chatrooms.create, {
      sessionId,
      teamStructureId: 'duo@1',
    });
    const messageId = await client.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'Route gate probe.',
      type: 'message',
    });
    expect(messageId, 'the seeded message must have an id from chatroom_messages').toBeTruthy();

    const failures: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error' && TABLE_MISMATCH.test(message.text())) {
        failures.push(message.text());
      }
    });
    page.on('pageerror', (error) => {
      if (TABLE_MISMATCH.test(error.message)) failures.push(error.message);
    });

    await page.goto(`/app/chatroom?id=${messageId}`);

    await expect(page.getByRole('heading', { name: 'Chatroom not found' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      page.getByText('This link points to a chatroom that is not available on this deployment.')
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Go to chatrooms' })).toBeVisible();
    await expect(page.getByPlaceholder('Type a message...')).toHaveCount(0);
    await expect(page.locator('[data-main-chat-composer]')).toHaveCount(0);
    expect(failures, 'no chatroom query may receive the message id').toEqual([]);
  });
});
