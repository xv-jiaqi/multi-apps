import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { UploadsConfig } from './uploads.config';

/** Presigned upload validity (CH-208): 10 minutes. */
export const PRESIGNED_PUT_EXPIRES_SECONDS = 600;

export type PresignPutRequest = {
  objectKey: string;
  contentType: string;
  contentLength: number;
  expiresInSeconds: number;
};

export type PresignedPut = {
  uploadUrl: string;
  expiresAt: Date;
};

/** Storage boundary for direct uploads. Implementations must sign the content type and length. */
export interface ObjectStorage {
  presignPut(request: PresignPutRequest): Promise<PresignedPut>;
}

function endpointUrl(endpoint: string): string {
  return /^https?:\/\//.test(endpoint) ? endpoint : `https://${endpoint}`;
}

/**
 * S3-compatible storage (MinIO in CI, S3-compatible OSS later). Path-style
 * addressing keeps one URL shape for both. Content-Type and Content-Length are
 * signed headers, so a PUT that differs from the declared type or size fails
 * the signature check.
 */
export class S3ObjectStorage implements ObjectStorage {
  private readonly client: S3Client;

  constructor(
    private readonly config: UploadsConfig,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.client = new S3Client({
      endpoint: endpointUrl(config.endpoint),
      region: config.region,
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.accessKeySecret,
      },
    });
  }

  async presignPut(request: PresignPutRequest): Promise<PresignedPut> {
    const issuedAt = this.now();
    const command = new PutObjectCommand({
      Bucket: this.config.bucket,
      Key: request.objectKey,
      ContentType: request.contentType,
      ContentLength: request.contentLength,
    });
    const uploadUrl = await getSignedUrl(this.client, command, {
      expiresIn: request.expiresInSeconds,
      signingDate: issuedAt,
      signableHeaders: new Set(['content-type', 'content-length']),
    });
    return {
      uploadUrl,
      expiresAt: new Date(issuedAt.getTime() + request.expiresInSeconds * 1000),
    };
  }
}
