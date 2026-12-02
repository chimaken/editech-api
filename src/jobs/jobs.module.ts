import { Module } from '@nestjs/common';
import { EmailProcessor } from './email.processor.js';
import { PayoutProcessor } from './payout.processor.js';
import { VideoTranscodeProcessor } from './video-transcode.processor.js';
import { AiCourseBuilderProcessor } from './ai-course-builder.processor.js';
import { CertificateProcessor } from './certificate.processor.js';
import { LearnerModule } from '../modules/learner/learner.module.js';
import { AiModule } from '../modules/ai/ai.module.js';

@Module({
  imports: [AiModule, LearnerModule],
  providers: [
    EmailProcessor,
    PayoutProcessor,
    VideoTranscodeProcessor,
    AiCourseBuilderProcessor,
    CertificateProcessor,
  ],
  exports: [
    EmailProcessor,
    PayoutProcessor,
    VideoTranscodeProcessor,
    AiCourseBuilderProcessor,
    CertificateProcessor,
  ],
})
export class JobsModule {}
