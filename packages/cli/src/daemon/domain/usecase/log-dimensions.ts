import { listLogDimensions } from './list-log-history.js';
import type { LogDimensionsQuery } from '../entities/log-dimensions-query.js';
import type { LogDimensions } from '../entities/log-history.js';

export function createLogDimensionsUseCase(deps: {
  reader: { listDimensions(input: LogDimensionsQuery): LogDimensions };
}) {
  return (input: LogDimensionsQuery) => listLogDimensions(deps.reader, input);
}
