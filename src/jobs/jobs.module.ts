import { Logger, Module } from '@nestjs/common';
import { PayoutProcessor } from './payout.processor.js';
import { VideoTranscodeProcessor } from './video-transcode.processor.js';
import { LearnerModule } from '../modules/learner/learner.module.js';
import { S3Module } from '../modules/s3/s3.module.js';

const logger = new Logger('JobsModule');
const workersEnabled = process.env.BULLMQ_WORKERS_ENABLED !== 'false';

if (!workersEnabled) {
  logger.warn(
    'BULLMQ_WORKERS_ENABLED=false — BullMQ background workers are disabled for this process.',
  );
}

/**
 * Only register processors for queues with active producers (payments & video transcoding).
 * Dormant stub processors (email, ai-course-builder, certificates) are intentionally omitted
 * until wired to live producers so they do not burn idle Redis polling commands.
 */
const activeWorkers = workersEnabled
  ? [PayoutProcessor, VideoTranscodeProcessor]
  : [];

@Module({
  imports: [LearnerModule, S3Module],
  providers: activeWorkers,
  exports: activeWorkers,
})
export class JobsModule {}
