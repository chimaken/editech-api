export const QUEUE_NAMES = {
  EMAIL: 'email-queue',
  PAYMENTS: 'payments-queue',
  VIDEO: 'video-transcode-queue',
  AI_COURSE: 'ai-course-builder-queue',
  CERTIFICATES: 'certificates-queue',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export const JOB_NAMES = {
  EMAIL: {
    SEND_TRANSACTIONAL: 'send-transactional-email',
  },
  PAYMENTS: {
    PROCESS_WEBHOOK: 'process-payment-webhook',
    PROCESS_PAYOUT: 'process-instructor-payout',
  },
  VIDEO: {
    TRANSCODE: 'transcode-lesson-video',
  },
  AI_COURSE: {
    BUILD_OUTLINE: 'build-course-outline',
  },
  CERTIFICATES: {
    GENERATE_PDF: 'generate-certificate-pdf',
  },
} as const;

/**
 * Low-overhead BullMQ Worker options tailored for hosted Redis tiers (e.g. Upstash / Redis Cloud).
 * Active jobs still execute immediately via blocking marker pops; these only reduce idle polling
 * and stalled-check Lua (`evalsha`) frequency by ~90%.
 */
export const BULLMQ_WORKER_OPTIONS = {
  drainDelay: 30,
  stalledInterval: 300_000,
  runRetryDelay: 60_000,
  maxStalledCount: 2,
} as const;
