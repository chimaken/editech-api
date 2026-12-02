import 'dotenv/config';
import { createReadStream, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

@Injectable()
export class S3Service {
  private readonly logger = new Logger(S3Service.name);
  private readonly s3: S3Client | null = null;
  private readonly defaultBucket: string;
  private readonly publicBaseUrl: string | null;

  constructor() {
    const accessKeyId =
      process.env.AWS_ACCESS_KEY_ID || process.env.R2_ACCESS_KEY_ID;
    const secretAccessKey =
      process.env.AWS_SECRET_ACCESS_KEY || process.env.R2_SECRET_ACCESS_KEY;
    const endpoint =
      process.env.AWS_ENDPOINT_URL_S3 ||
      process.env.R2_ENDPOINT ||
      process.env.S3_ENDPOINT;
    const region = process.env.AWS_REGION || 'auto';

    this.defaultBucket =
      process.env.R2_BUCKET_NAME || process.env.S3_BUCKET_NAME || '';
    this.publicBaseUrl = process.env.R2_PUBLIC_URL
      ? process.env.R2_PUBLIC_URL.replace(/\/+$/, '')
      : null;

    if (accessKeyId && secretAccessKey && endpoint && this.defaultBucket) {
      this.s3 = new S3Client({
        region,
        endpoint,
        forcePathStyle: true,
        credentials: {
          accessKeyId,
          secretAccessKey,
        },
      });
      this.logger.log(
        `Cloudflare R2 / S3 client initialized (bucket: ${this.defaultBucket}, publicUrl: ${this.publicBaseUrl ?? 'signed-only'})`,
      );
    } else {
      this.logger.warn(
        'Cloudflare R2 credentials incomplete. Set AWS_ENDPOINT_URL_S3, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, and R2_BUCKET_NAME to enable storage operations.',
      );
    }
  }

  isConfigured(): boolean {
    return this.s3 !== null && Boolean(this.defaultBucket);
  }

  private requireClient(bucket?: string): { client: S3Client; bucket: string } {
    const targetBucket = bucket || this.defaultBucket;
    if (!this.s3 || !targetBucket) {
      throw new ServiceUnavailableException({
        code: 'STORAGE_NOT_CONFIGURED',
        message:
          'Cloudflare R2 storage is not configured. Set AWS_ENDPOINT_URL_S3, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, and R2_BUCKET_NAME.',
      });
    }
    return { client: this.s3, bucket: targetBucket };
  }

  /**
   * Build the public CDN URL if R2_PUBLIC_URL is set, otherwise null.
   */
  getPublicUrl(key: string): string | null {
    if (!this.publicBaseUrl) {
      return null;
    }
    const cleanKey = key.replace(/^\/+/, '');
    return `${this.publicBaseUrl}/${cleanKey}`;
  }

  /**
   * Resolve a playable/downloadable URL: prefers R2_PUBLIC_URL, falls back to signed GET URL.
   */
  async resolveAssetUrl(
    key: string,
    options?: { fileName?: string; expiresIn?: number; bucket?: string },
  ): Promise<string> {
    const publicUrl = this.getPublicUrl(key);
    if (publicUrl && !options?.fileName) {
      return publicUrl;
    }
    return this.getDownloadPresignedUrl(
      key,
      options?.fileName,
      options?.expiresIn ?? 3600,
      options?.bucket,
    );
  }

  /**
   * Generate a real signed PUT URL for direct browser-to-R2 upload (SCRUM-36/37)
   */
  async getUploadPresignedUrl(
    key: string,
    contentType = 'video/mp4',
    expiresIn = 900,
    bucket?: string,
  ): Promise<{ uploadUrl: string; key: string; expiresIn: number }> {
    const { client, bucket: targetBucket } = this.requireClient(bucket);

    const command = new PutObjectCommand({
      Bucket: targetBucket,
      Key: key,
      ContentType: contentType,
    });

    const uploadUrl = await getSignedUrl(client, command, { expiresIn });
    return { uploadUrl, key, expiresIn };
  }

  /**
   * Generate a signed GET URL for viewing or downloading an R2 object
   */
  async getDownloadPresignedUrl(
    key: string,
    fileName?: string,
    expiresIn = 3600,
    bucket?: string,
  ): Promise<string> {
    const { client, bucket: targetBucket } = this.requireClient(bucket);

    const safeFileName = fileName
      ? fileName.replace(/[^a-zA-Z0-9._ -]/g, '_')
      : undefined;

    const command = new GetObjectCommand({
      Bucket: targetBucket,
      Key: key,
      ...(safeFileName
        ? {
            ResponseContentDisposition: `attachment; filename="${safeFileName}"`,
          }
        : {}),
    });

    return getSignedUrl(client, command, { expiresIn });
  }

  /**
   * Verify whether a file exists in Cloudflare R2 via HeadObject
   */
  async fileExists(key: string, bucket?: string): Promise<boolean> {
    const { client, bucket: targetBucket } = this.requireClient(bucket);
    try {
      const command = new HeadObjectCommand({ Bucket: targetBucket, Key: key });
      await client.send(command);
      return true;
    } catch (err: unknown) {
      const name =
        typeof err === 'object' && err !== null && 'name' in err
          ? String(err.name)
          : '';
      const statusCode =
        typeof err === 'object' &&
        err !== null &&
        '$metadata' in err &&
        typeof (err as { $metadata?: { httpStatusCode?: number } }).$metadata
          ?.httpStatusCode === 'number'
          ? (err as { $metadata: { httpStatusCode: number } }).$metadata
              .httpStatusCode
          : undefined;

      if (name === 'NotFound' || name === 'NoSuchKey' || statusCode === 404) {
        return false;
      }
      throw err;
    }
  }

  /**
   * Fetch object metadata (size & content type) from Cloudflare R2
   */
  async getObjectMetadata(
    key: string,
    bucket?: string,
  ): Promise<{ contentLength?: number; contentType?: string } | null> {
    const { client, bucket: targetBucket } = this.requireClient(bucket);
    try {
      const res = await client.send(
        new HeadObjectCommand({ Bucket: targetBucket, Key: key }),
      );
      return {
        contentLength: res.ContentLength,
        contentType: res.ContentType,
      };
    } catch (err: unknown) {
      const statusCode =
        typeof err === 'object' &&
        err !== null &&
        '$metadata' in err &&
        typeof (err as { $metadata?: { httpStatusCode?: number } }).$metadata
          ?.httpStatusCode === 'number'
          ? (err as { $metadata: { httpStatusCode: number } }).$metadata
              .httpStatusCode
          : undefined;
      if (statusCode === 404) {
        return null;
      }
      throw err;
    }
  }

  /**
   * Stream an R2 object to a local file path (used by FFmpeg transcoding worker)
   */
  async downloadToFile(
    key: string,
    destinationPath: string,
    bucket?: string,
  ): Promise<void> {
    const { client, bucket: targetBucket } = this.requireClient(bucket);
    const res = await client.send(
      new GetObjectCommand({ Bucket: targetBucket, Key: key }),
    );

    if (!res.Body) {
      throw new Error(`Empty response body when downloading R2 object: ${key}`);
    }

    const bodyStream =
      res.Body instanceof Readable
        ? res.Body
        : Readable.fromWeb(res.Body.transformToWebStream() as never);

    await pipeline(bodyStream, createWriteStream(destinationPath));
  }

  /**
   * Upload a local file from disk to Cloudflare R2
   */
  async uploadLocalFile(
    key: string,
    localPath: string,
    contentType: string,
    options?: { cacheControl?: string; bucket?: string },
  ): Promise<{ key: string; url: string }> {
    const { client, bucket: targetBucket } = this.requireClient(
      options?.bucket,
    );

    await client.send(
      new PutObjectCommand({
        Bucket: targetBucket,
        Key: key,
        Body: createReadStream(localPath),
        ContentType: contentType,
        ...(options?.cacheControl
          ? { CacheControl: options.cacheControl }
          : {}),
      }),
    );

    const url = await this.resolveAssetUrl(key, { bucket: targetBucket });
    return { key, url };
  }

  async uploadFile(
    bucket: string | undefined,
    key: string,
    body: Buffer | Uint8Array | string,
    contentType?: string,
  ) {
    const { client, bucket: targetBucket } = this.requireClient(bucket);
    const command = new PutObjectCommand({
      Bucket: targetBucket,
      Key: key,
      Body: body,
      ...(contentType ? { ContentType: contentType } : {}),
    });
    await client.send(command);
    return { key };
  }

  async deleteObject(key: string, bucket?: string): Promise<void> {
    const { client, bucket: targetBucket } = this.requireClient(bucket);
    await client.send(
      new DeleteObjectCommand({
        Bucket: targetBucket,
        Key: key,
      }),
    );
  }

  async getPresignedUrl(
    bucket: string | undefined,
    key: string,
    expiresIn = 3600,
  ) {
    return this.getDownloadPresignedUrl(key, undefined, expiresIn, bucket);
  }
}
