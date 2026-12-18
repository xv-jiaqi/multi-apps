import { z } from 'zod';

export const UPLOAD_OSS_ENV_KEYS = [
  'OSS_ENDPOINT',
  'OSS_REGION',
  'OSS_BUCKET',
  'OSS_ACCESS_KEY_ID',
  'OSS_ACCESS_KEY_SECRET',
  'OSS_PUBLIC_BASE_URL',
] as const;

export type UploadOssEnvKey = (typeof UPLOAD_OSS_ENV_KEYS)[number];

export type UploadsConfig = {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  accessKeySecret: string;
  publicBaseUrl: string;
};

type EnvMap = Readonly<Record<string, string | undefined>>;

const nonEmpty = z.string().trim().min(1);
const httpsUrl = z
  .string()
  .trim()
  .regex(/^https:\/\//);

const uploadsEnvSchema = z.object({
  OSS_ENDPOINT: nonEmpty,
  OSS_REGION: nonEmpty,
  OSS_BUCKET: nonEmpty,
  OSS_ACCESS_KEY_ID: nonEmpty,
  OSS_ACCESS_KEY_SECRET: nonEmpty,
  OSS_PUBLIC_BASE_URL: nonEmpty,
});

/** In production both public-facing URLs must be https (CH-208). */
const productionUploadsEnvSchema = uploadsEnvSchema.extend({
  OSS_ENDPOINT: httpsUrl,
  OSS_PUBLIC_BASE_URL: httpsUrl,
});

function isProduction(env: EnvMap): boolean {
  return env.ENV_NAME?.trim() === 'production';
}

/**
 * The https-only variables that fail in production, by name only. Empty when
 * storage is fine or simply unset. Safe to log: names, never values.
 */
export function uploadsProductionHttpsViolations(
  env: EnvMap,
): Array<'OSS_ENDPOINT' | 'OSS_PUBLIC_BASE_URL'> {
  if (!isProduction(env)) return [];
  if (!uploadsEnvSchema.safeParse(env).success) return [];
  return (['OSS_ENDPOINT', 'OSS_PUBLIC_BASE_URL'] as const).filter(
    (key) => !httpsUrl.safeParse(env[key]).success,
  );
}

/**
 * All six placeholders must be non-empty. A missing or blank value means
 * uploads are not configured. With ENV_NAME=production, OSS_ENDPOINT and
 * OSS_PUBLIC_BASE_URL must start with https://, otherwise uploads are not
 * configured either. Callers must not put the key names in client errors.
 */
export function readUploadsConfig(env: EnvMap): UploadsConfig | undefined {
  const schema = isProduction(env) ? productionUploadsEnvSchema : uploadsEnvSchema;
  const parsed = schema.safeParse(env);
  if (!parsed.success) return undefined;
  const value = parsed.data;
  return {
    endpoint: value.OSS_ENDPOINT,
    region: value.OSS_REGION,
    bucket: value.OSS_BUCKET,
    accessKeyId: value.OSS_ACCESS_KEY_ID,
    accessKeySecret: value.OSS_ACCESS_KEY_SECRET,
    publicBaseUrl: value.OSS_PUBLIC_BASE_URL,
  };
}
