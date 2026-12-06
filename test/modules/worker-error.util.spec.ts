import { jest } from '@jest/globals';
import type { Logger } from '@nestjs/common';
import {
  handleBullWorkerError,
  type PausableWorker,
  type WorkerErrorThrottleState,
} from '../../src/jobs/worker-error.util.js';

describe('handleBullWorkerError (Redis resilience)', () => {
  it('pauses the worker once and logs a single warning on Redis quota exhaustion', () => {
    const mockWarn = jest.fn();
    const mockPause = jest.fn<() => Promise<void>>(async () => undefined);
    const logger = { warn: mockWarn } as unknown as Logger;
    const worker: PausableWorker = { pause: mockPause };
    const state: WorkerErrorThrottleState = {
      lastLoggedAt: 0,
      pausedForQuota: false,
    };

    const quotaErr = new Error(
      'ERR max requests limit exceeded. Limit: 500000, Usage: 500000.',
    );

    handleBullWorkerError(logger, 'payments-queue', quotaErr, state, worker);
    handleBullWorkerError(logger, 'payments-queue', quotaErr, state, worker);

    expect(state.pausedForQuota).toBe(true);
    expect(mockPause).toHaveBeenCalledTimes(1);
    expect(mockPause).toHaveBeenCalledWith(true);
    expect(mockWarn).toHaveBeenCalledTimes(1);
  });

  it('throttles repeated transient Redis error logs within 60 seconds', () => {
    const mockWarn = jest.fn();
    const mockPause = jest.fn<() => Promise<void>>(async () => undefined);
    const logger = { warn: mockWarn } as unknown as Logger;
    const worker: PausableWorker = { pause: mockPause };
    const state: WorkerErrorThrottleState = {
      lastLoggedAt: 0,
      pausedForQuota: false,
    };

    const connErr = new Error('ECONNRESET');

    handleBullWorkerError(
      logger,
      'video-transcode-queue',
      connErr,
      state,
      worker,
    );
    handleBullWorkerError(
      logger,
      'video-transcode-queue',
      connErr,
      state,
      worker,
    );

    expect(state.pausedForQuota).toBe(false);
    expect(mockPause).not.toHaveBeenCalled();
    expect(mockWarn).toHaveBeenCalledTimes(1);
  });
});
