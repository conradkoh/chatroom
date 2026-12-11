import { beforeEach, describe, expect, it, vi } from 'vitest';

import { daemonStart } from './index.js';

const { startDaemon, startContainerDaemon, isContainerMode } = vi.hoisted(() => ({
  startDaemon: vi.fn(async () => undefined),
  startContainerDaemon: vi.fn(async () => undefined),
  isContainerMode: vi.fn(() => false),
}));

vi.mock('../../../daemon/entry/start-daemon.js', () => ({ startDaemon }));
vi.mock('../../../daemon/container/start-container-daemon.js', () => ({ startContainerDaemon }));
vi.mock('../../../daemon/container/credential-file.js', () => ({ isContainerMode }));

describe('daemonStart', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isContainerMode.mockReturnValue(false);
  });

  it('starts the host daemon on the host path', async () => {
    await daemonStart();

    expect(startDaemon).toHaveBeenCalledOnce();
    expect(startContainerDaemon).not.toHaveBeenCalled();
  });

  it('starts only the container daemon in container mode', async () => {
    isContainerMode.mockReturnValue(true);

    await daemonStart();

    expect(startContainerDaemon).toHaveBeenCalledOnce();
    expect(startDaemon).not.toHaveBeenCalled();
  });
});
