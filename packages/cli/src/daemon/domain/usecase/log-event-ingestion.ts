import type { ChatroomEventRecord, EventStreamEntry } from '../entities/event-stream-entry.js';

export function createLogEventIngestionUseCase(deps: {
  writer: { writeChatroomEvent(event: ChatroomEventRecord): EventStreamEntry };
}) {
  return (event: ChatroomEventRecord): EventStreamEntry => deps.writer.writeChatroomEvent(event);
}
