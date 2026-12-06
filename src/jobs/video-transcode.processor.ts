import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Injectable, Logger } from '@nestjs/common';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { VideoProcessingStatus } from '@prisma/client';
import type { Job } from 'bullmq';
import {
  BULLMQ_WORKER_OPTIONS,
  JOB_NAMES,
  QUEUE_NAMES,
} from '../modules/queue/queue.constants.js';
import { PrismaService } from '../modules/prisma/prisma.service.js';
import { S3Service } from '../modules/s3/s3.service.js';
import {
  handleBullWorkerError,
  type WorkerErrorThrottleState,
} from './worker-error.util.js';

const execFileAsync = promisify(execFile);

export interface VideoTranscodeJobPayload {
  lessonId: string;
  sourceKey: string;
  courseId: string;
}

interface RenditionSpec {
  label: string;
  width: number;
  height: number;
  videoBitrate: string;
  maxRate: string;
  bufSize: string;
  audioBitrate: string;
  bandwidth: number;
}

const RENDITION_LADDER: RenditionSpec[] = [
  {
    label: '360p',
    width: 640,
    height: 360,
    videoBitrate: '800k',
    maxRate: '856k',
    bufSize: '1200k',
    audioBitrate: '96k',
    bandwidth: 900000,
  },
  {
    label: '720p',
    width: 1280,
    height: 720,
    videoBitrate: '2800k',
    maxRate: '2996k',
    bufSize: '4200k',
    audioBitrate: '128k',
    bandwidth: 2950000,
  },
  {
    label: '1080p',
    width: 1920,
    height: 1080,
    videoBitrate: '5000k',
    maxRate: '5350k',
    bufSize: '7500k',
    audioBitrate: '192k',
    bandwidth: 5200000,
  },
];

interface ProbeMetadata {
  width: number;
  height: number;
  durationSeconds: number;
}

@Injectable()
@Processor(QUEUE_NAMES.VIDEO, BULLMQ_WORKER_OPTIONS)
export class VideoTranscodeProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoTranscodeProcessor.name);
  private readonly errorState: WorkerErrorThrottleState = {
    lastLoggedAt: 0,
    pausedForQuota: false,
  };
  private readonly ffmpegBin = process.env.FFMPEG_PATH || 'ffmpeg';
  private readonly ffprobeBin = process.env.FFPROBE_PATH || 'ffprobe';

  constructor(
    private readonly prisma: PrismaService,
    private readonly s3Service: S3Service,
  ) {
    super();
  }

  @OnWorkerEvent('error')
  onWorkerError(err: Error) {
    handleBullWorkerError(
      this.logger,
      QUEUE_NAMES.VIDEO,
      err,
      this.errorState,
      this.worker,
    );
  }

  async process(
    job: Job<VideoTranscodeJobPayload, unknown, string>,
  ): Promise<unknown> {
    this.logger.log(
      `Processing video transcoding job ${job.id} for lesson: ${job.data?.lessonId}`,
    );

    if (job.name !== JOB_NAMES.VIDEO.TRANSCODE) {
      return { unhandled: true };
    }

    const { lessonId, courseId, sourceKey } = job.data;
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), `editech-transcode-${lessonId}-`),
    );

    try {
      await this.prisma.lesson.update({
        where: { id: lessonId },
        data: {
          videoStatus: VideoProcessingStatus.PROCESSING,
          videoError: null,
        },
      });

      const sourceExt = path.extname(sourceKey) || '.mp4';
      const rawInputPath = path.join(tempDir, `source${sourceExt}`);

      this.logger.log(`Downloading raw video [${sourceKey}] from R2...`);
      await this.s3Service.downloadToFile(sourceKey, rawInputPath);

      const probe = await this.probeVideo(rawInputPath);
      this.logger.log(
        `Probed lesson ${lessonId} video: ${probe.width}x${probe.height}, ${probe.durationSeconds}s`,
      );

      const renditions = this.selectRenditions(probe.height);
      const outputDir = path.join(tempDir, 'hls');
      await fs.mkdir(outputDir, { recursive: true });

      const hlsPrefix = `courses/${courseId}/lessons/${lessonId}/hls/${Date.now()}`;
      const uploadedQualities: Array<{
        label: string;
        height?: number;
        bandwidth?: number;
        mimeType: string;
        url: string;
        key: string;
      }> = [];

      const masterLines = ['#EXTM3U', '#EXT-X-VERSION:3'];

      for (const spec of renditions) {
        const playlistFile = `${spec.label}.m3u8`;
        const playlistPath = path.join(outputDir, playlistFile);
        const segmentPattern = path.join(outputDir, `${spec.label}_%03d.ts`);

        await this.transcodeRendition(
          rawInputPath,
          playlistPath,
          segmentPattern,
          spec,
        );

        const files = await fs.readdir(outputDir);
        const segmentFiles = files
          .filter((f) => f.startsWith(`${spec.label}_`) && f.endsWith('.ts'))
          .sort();

        for (const segFile of segmentFiles) {
          await this.s3Service.uploadLocalFile(
            `${hlsPrefix}/${segFile}`,
            path.join(outputDir, segFile),
            'video/MP2T',
            { cacheControl: 'public, max-age=31536000, immutable' },
          );
        }

        const uploadedPlaylist = await this.s3Service.uploadLocalFile(
          `${hlsPrefix}/${playlistFile}`,
          playlistPath,
          'application/vnd.apple.mpegurl',
          { cacheControl: 'public, max-age=300' },
        );

        masterLines.push(
          `#EXT-X-STREAM-INF:BANDWIDTH=${spec.bandwidth},RESOLUTION=${spec.width}x${spec.height}`,
          playlistFile,
        );

        uploadedQualities.push({
          label: spec.label,
          height: spec.height,
          bandwidth: spec.bandwidth,
          mimeType: 'application/vnd.apple.mpegurl',
          url: uploadedPlaylist.url,
          key: uploadedPlaylist.key,
        });
      }

      const masterPath = path.join(outputDir, 'master.m3u8');
      await fs.writeFile(masterPath, `${masterLines.join('\n')}\n`, 'utf8');

      const uploadedMaster = await this.s3Service.uploadLocalFile(
        `${hlsPrefix}/master.m3u8`,
        masterPath,
        'application/vnd.apple.mpegurl',
        { cacheControl: 'public, max-age=300' },
      );

      const allQualities = [
        {
          label: 'Auto',
          mimeType: 'application/vnd.apple.mpegurl',
          url: uploadedMaster.url,
          key: uploadedMaster.key,
        },
        ...uploadedQualities,
      ];

      await this.prisma.lesson.update({
        where: { id: lessonId },
        data: {
          videoStatus: VideoProcessingStatus.READY,
          videoUrl: uploadedMaster.url,
          ...(probe.durationSeconds > 0
            ? { videoDuration: Math.round(probe.durationSeconds) }
            : {}),
          videoQualities: allQualities,
          videoError: null,
        },
      });

      if (probe.durationSeconds > 0) {
        const durationAgg = await this.prisma.lesson.aggregate({
          where: { courseId, deletedAt: null },
          _sum: { videoDuration: true },
        });
        await this.prisma.course.update({
          where: { id: courseId },
          data: {
            totalDuration: durationAgg._sum.videoDuration ?? 0,
          },
        });
      }

      this.logger.log(
        `Transcoding complete for lesson ${lessonId}: ${uploadedMaster.url} (${renditions.map((r) => r.label).join(', ')})`,
      );

      return {
        transcoded: true,
        lessonId,
        hlsPlaylistUrl: uploadedMaster.url,
        qualities: allQualities,
        durationSeconds: Math.round(probe.durationSeconds),
        completedAt: new Date().toISOString(),
      };
    } catch (err: unknown) {
      const errorMessage =
        err instanceof Error ? err.message : 'Unknown video transcoding error';
      this.logger.error(
        `Video transcoding failed for lesson ${lessonId}: ${errorMessage}`,
        err instanceof Error ? err.stack : undefined,
      );

      await this.prisma.lesson
        .update({
          where: { id: lessonId },
          data: {
            videoStatus: VideoProcessingStatus.FAILED,
            videoError: errorMessage.slice(0, 500),
          },
        })
        .catch((dbErr) => {
          this.logger.error(
            `Failed to persist video FAILED status for lesson ${lessonId}`,
            dbErr,
          );
        });

      throw err;
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  private selectRenditions(sourceHeight: number): RenditionSpec[] {
    const selected = RENDITION_LADDER.filter(
      (r) => r.height <= 360 || sourceHeight >= r.height - 120,
    );
    return selected.length > 0 ? selected : [RENDITION_LADDER[0]];
  }

  private async probeVideo(inputPath: string): Promise<ProbeMetadata> {
    const { stdout } = await execFileAsync(this.ffprobeBin, [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      inputPath,
    ]);

    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{
        codec_type?: string;
        width?: number;
        height?: number;
      }>;
    };

    const videoStream = parsed.streams?.find((s) => s.codec_type === 'video');
    const durationSeconds = Number(parsed.format?.duration ?? 0);

    return {
      width: videoStream?.width ?? 1280,
      height: videoStream?.height ?? 720,
      durationSeconds: Number.isFinite(durationSeconds) ? durationSeconds : 0,
    };
  }

  private async transcodeRendition(
    inputPath: string,
    playlistPath: string,
    segmentPattern: string,
    spec: RenditionSpec,
  ): Promise<void> {
    await execFileAsync(this.ffmpegBin, [
      '-y',
      '-i',
      inputPath,
      '-vf',
      `scale=w=${spec.width}:h=${spec.height}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
      '-c:a',
      'aac',
      '-ar',
      '48000',
      '-b:a',
      spec.audioBitrate,
      '-c:v',
      'libx264',
      '-profile:v',
      'main',
      '-crf',
      '22',
      '-sc_threshold',
      '0',
      '-g',
      '48',
      '-keyint_min',
      '48',
      '-b:v',
      spec.videoBitrate,
      '-maxrate',
      spec.maxRate,
      '-bufsize',
      spec.bufSize,
      '-hls_time',
      '6',
      '-hls_playlist_type',
      'vod',
      '-hls_segment_filename',
      segmentPattern,
      playlistPath,
    ]);
  }
}
