/** Pure event-stream record shapes shared by the event-stream use cases. */

export type ChatroomEventRecord = Record<string, unknown> & {
  type: string;
  timestamp: number;
};

export type EventStreamEntry = {
  id: number;
  timestamp: number;
  type: string;
  payload: ChatroomEventRecord;
};
