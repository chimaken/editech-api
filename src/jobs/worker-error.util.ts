import type { Logger } from '@nestjs/common';

export interface PausableWorker {
  pause(doNotWaitActive?: boolean): Promise<void>;
}

export interface WorkerErrorThrottleState {
  lastLoggedAt: number;
  pausedForQuota: boolean;
}

const LOG_THROTTLE_MS = 60_000;

/**
 * Non-blocking BullMQ worker error handler.
 * - Prevents unhandled worker 'error' events from crashing or spamming the Node process.
 * - Detects Redis quota exhaustion (e.g. Upstash "max requests limit exceeded") and
 *   pauses the worker locally so polling stops cleanly while HTTP routes keep serving.
 * - Throttles repeated transient Redis error logs to at most once per minute.
 */
export function handleBullWorkerError(
  logger: Logger,
  queueName: string,
  err: Error,
  state: WorkerErrorThrottleState,
  worker?: PausableWorker,
): void {
  const message = err?.message || String(err);
  const isQuotaError = /max requests limit exceeded/i.test(message);

  if (isQuotaError) {
    if (!state.pausedForQuota) {
      state.pausedForQuota = true;
      state.lastLoggedAt = Date.now();
      logger.warn(
        `[${queueName}] Redis request quota exceeded — pausing worker locally so HTTP API stays non-blocking. Swap REDIS_URL or upgrade Redis and restart to resume background jobs.`,
      );
      if (worker) {
        void worker.pause(true).catch(() => undefined);
      }
    }
    return;
  }

  const now = Date.now();
  if (now - state.lastLoggedAt >= LOG_THROTTLE_MS) {
    state.lastLoggedAt = now;
    logger.warn(`[${queueName}] Worker Redis error (non-blocking): ${message}`);
  }
}
