export type LogDimensionsQuery = {
  chatroomId: string;
  fromTimestamp: number;
  toTimestamp: number;
  limit?: number | undefined;
};
