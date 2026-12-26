# Command queue

The command queue is the low-level FIFO transport used by
`AgentProcessManagerService`. Application callers must use the service API;
use this component directly only when implementing or testing queue
infrastructure.

## Guarantees

- Messages are ordered within a `messageGroupId`.
- A message group with an unexpired lease is not eligible for receive.
- Different message groups are processed concurrently. A slow dispatch in one group does not block
  another group.
- Receiving claims a temporary visibility lease; it does not delete a message.
- The consumer deletes a message once dispatch settles, whether it succeeded or failed.
- Successful processing publishes its result; failed processing publishes the error and warns.

## Construction

Create the queue at composition time and share it with its consumer:

```ts
import { createCommandQueue } from './index.js';

const queue = createCommandQueue();
```

The default implementation uses an in-memory store. A custom
`CommandQueueStore` can be supplied when a persistent strategy is needed.

## Writing and receiving messages

Writing stores a message but does not execute it:

```ts
await queue.sendMessage({
  messageGroupId: `${chatroomId}:${role.toLowerCase()}`,
  body: command,
  deduplicationId: commandId,
});
```

Receiving claims the next available message in each selected group:

```ts
const [message] = await queue.receiveMessages({
  maxNumberOfMessages: 1,
  visibilityTimeoutMs: 30_000,
});

if (message) {
  await dispatch(message.body);
  await queue.deleteMessage(message.receiptHandle);
}
```

Long-running handlers must renew the visibility lease:

```ts
await queue.changeMessageVisibility(message.receiptHandle, 60_000);
```

## Purging

`purge()` requires an explicit scope. Use `{ scope: 'all' }` for a full queue
purge, or use a message-group prefix to limit the purge:

```ts
await queue.purge({
  scope: 'message-group-prefix',
  messageGroupPrefix: `${chatroomId}:`,
});
```

The manager service uses a message-group prefix to purge either an entire
chatroom or one chatroom role during reset. Purging is not a substitute for
normal command processing and must only be used by reset coordination.

## Consumer

The service normally constructs and owns the consumer. For infrastructure
tests or another composition root, a consumer requires a queue, dispatcher,
notifier, and optional polling settings:

```ts
const consumer = new CommandQueueConsumer({
  queue,
  notifier,
  dispatch: async (message) => dispatch(message.body),
});

consumer.start();
await consumer.stop();
```

The consumer renews visibility while dispatching, publishes the execution
outcome, and deletes the message once dispatch settles. A failed command is
reported to its caller and can be enqueued again by the caller; it is not
redelivered, because a permanently failing command would otherwise hold its
FIFO group's lease and block every later command in that group.

The consumer receives serially: one `receiveMessages` call at a time. It starts
dispatch for each received message without waiting for the dispatch to finish.
`stop()` waits for every in-flight dispatch to settle. `runOnce()` resolves when
dispatch starts, not when dispatch finishes.
