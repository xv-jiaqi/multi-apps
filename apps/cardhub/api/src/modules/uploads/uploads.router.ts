import { Injectable } from '@nestjs/common';
import { TRPCError } from '@trpc/server';
import { randomUUID } from 'node:crypto';
import {
  APP_ERROR_CODES,
  createPresignedPutInput,
  t,
  type CreatePresignedPutResult,
  type UploadContentType,
} from '@repo/shared';
import { TrpcBase } from '../../trpc/trpc-base';
import { isActiveAdmin } from '../../trpc/active-admin';
import {
  PRESIGNED_PUT_EXPIRES_SECONDS,
  S3ObjectStorage,
  type ObjectStorage,
} from './object-storage';
import { readUploadsConfig, type UploadsConfig } from './uploads.config';
import { buildPresignedPutResult, buildUploadObjectKey } from './uploads.object-key';

type EnvMap = Readonly<Record<string, string | undefined>>;

export type PresignPutFn = (input: {
  config: UploadsConfig;
  objectKey: string;
  contentType: UploadContentType;
  contentLength: number;
  expiresInSeconds: number;
}) => Promise<{ uploadUrl: string; expiresAt: Date }>;

export type UploadsRouterDeps = {
  env?: () => EnvMap;
  /** Test seam. Production builds an S3ObjectStorage from the env config. */
  presign?: PresignPutFn;
  now?: () => Date;
  newId?: () => string;
};

function notConfigured(): TRPCError {
  return new TRPCError({
    code: 'PRECONDITION_FAILED',
    message: t('zh-CN', 'error.app.UPLOADS_NOT_CONFIGURED'),
    cause: { appCode: APP_ERROR_CODES.UPLOADS_NOT_CONFIGURED },
  });
}

function storageFailure(): TRPCError {
  return new TRPCError({
    code: 'INTERNAL_SERVER_ERROR',
    message: t('zh-CN', 'error.internal'),
  });
}

function forbidden(): TRPCError {
  return new TRPCError({
    code: 'FORBIDDEN',
    message: t('zh-CN', 'error.app.FORBIDDEN'),
    cause: { appCode: APP_ERROR_CODES.FORBIDDEN },
  });
}

function storagePresign(now: () => Date): PresignPutFn {
  return async ({ config, objectKey, contentType, contentLength, expiresInSeconds }) => {
    const storage: ObjectStorage = new S3ObjectStorage(config, now);
    return storage.presignPut({ objectKey, contentType, contentLength, expiresInSeconds });
  };
}

@Injectable()
export class UploadsRouter {
  constructor(private readonly t: TrpcBase) {}

  build(deps: UploadsRouterDeps = {}) {
    const t = this.t;
    const env = deps.env ?? (() => process.env);
    const now = deps.now ?? (() => new Date());
    const newId = deps.newId ?? (() => randomUUID());
    const presign = deps.presign ?? storagePresign(now);
    // activeUserProcedure rejects banned callers, banned admins included.
    const procedure = t.activeUserProcedure.use(t.userRateLimit('uploadCreatePresignedPut'));

    return t.router({
      createPresignedPut: procedure
        .input(createPresignedPutInput)
        .mutation(async ({ ctx, input }): Promise<CreatePresignedPutResult> => {
          if (!ctx.user) {
            throw new TRPCError({
              code: 'UNAUTHORIZED',
              cause: { appCode: APP_ERROR_CODES.UNAUTHORIZED },
            });
          }
          if (input.purpose !== 'listing' && !isActiveAdmin(ctx.user)) {
            throw forbidden();
          }
          const config = readUploadsConfig(env());
          if (!config) {
            throw notConfigured();
          }
          const objectKey = buildUploadObjectKey({
            purpose: input.purpose,
            userId: ctx.user.sub,
            contentType: input.contentType,
            now: now(),
            id: newId(),
          });
          let signed: Awaited<ReturnType<PresignPutFn>>;
          try {
            signed = await presign({
              config,
              objectKey,
              contentType: input.contentType,
              contentLength: input.size,
              expiresInSeconds: PRESIGNED_PUT_EXPIRES_SECONDS,
            });
          } catch {
            // A malformed OSS_ENDPOINT fails inside the storage SDK. Answer 500
            // with the generic message so SDK error text never reaches the client.
            throw storageFailure();
          }
          return buildPresignedPutResult({
            uploadUrl: signed.uploadUrl,
            publicBaseUrl: config.publicBaseUrl,
            objectKey,
            contentType: input.contentType,
            expiresAt: signed.expiresAt,
          });
        }),
    });
  }
}
