import { readUploadsConfig, uploadsProductionHttpsViolations } from './uploads.config';

const complete = {
  OSS_ENDPOINT: 'oss-cn-hongkong.aliyuncs.com',
  OSS_REGION: 'cn-hongkong',
  OSS_BUCKET: 'cardhub-uploads',
  OSS_ACCESS_KEY_ID: 'id',
  OSS_ACCESS_KEY_SECRET: 'secret',
  OSS_PUBLIC_BASE_URL: 'https://cdn.example.com',
};

describe('readUploadsConfig', () => {
  it('returns nothing when any placeholder is missing or blank', () => {
    expect(readUploadsConfig({})).toBeUndefined();
    expect(readUploadsConfig({ ...complete, OSS_BUCKET: '' })).toBeUndefined();
    expect(readUploadsConfig({ ...complete, OSS_REGION: undefined })).toBeUndefined();
    expect(readUploadsConfig({ ...complete, OSS_ACCESS_KEY_SECRET: '   ' })).toBeUndefined();
    expect(readUploadsConfig({ ...complete, OSS_PUBLIC_BASE_URL: undefined })).toBeUndefined();
  });

  it('trims values when all six are set', () => {
    expect(
      readUploadsConfig({ ...complete, ENV_NAME: 'test', OSS_BUCKET: '  cardhub-uploads  ' }),
    ).toEqual({
      endpoint: 'oss-cn-hongkong.aliyuncs.com',
      region: 'cn-hongkong',
      bucket: 'cardhub-uploads',
      accessKeyId: 'id',
      accessKeySecret: 'secret',
      publicBaseUrl: 'https://cdn.example.com',
    });
  });

  const httpsEnv = {
    ...complete,
    OSS_REGION: 'cn-hongkong',
    OSS_ENDPOINT: 'https://oss-cn-hongkong.aliyuncs.com',
    OSS_PUBLIC_BASE_URL: 'https://cdn.example.com',
  };

  it('prod with http OSS_PUBLIC_BASE_URL or OSS_ENDPOINT is not configured', () => {
    expect(
      readUploadsConfig({
        ...httpsEnv,
        ENV_NAME: 'prod',
        OSS_PUBLIC_BASE_URL: 'http://cdn.example.com',
      }),
    ).toBeUndefined();
    expect(
      readUploadsConfig({
        ...httpsEnv,
        ENV_NAME: 'prod',
        OSS_ENDPOINT: 'http://oss-cn-hongkong.aliyuncs.com',
      }),
    ).toBeUndefined();
    expect(
      uploadsProductionHttpsViolations({
        ...httpsEnv,
        ENV_NAME: 'prod',
        OSS_PUBLIC_BASE_URL: 'http://cdn.example.com',
        OSS_ENDPOINT: 'http://oss-cn-hongkong.aliyuncs.com',
      }),
    ).toEqual(['OSS_ENDPOINT', 'OSS_PUBLIC_BASE_URL']);
  });

  it('prod with https on both URLs is configured', () => {
    expect(readUploadsConfig({ ...httpsEnv, ENV_NAME: 'prod' })).toMatchObject({
      endpoint: 'https://oss-cn-hongkong.aliyuncs.com',
      publicBaseUrl: 'https://cdn.example.com',
    });
    expect(uploadsProductionHttpsViolations({ ...httpsEnv, ENV_NAME: 'prod' })).toEqual([]);
  });

  it('non-prod ENV_NAME allows http URLs (MinIO)', () => {
    const httpEnv = {
      ...httpsEnv,
      OSS_ENDPOINT: 'http://127.0.0.1:9000',
      OSS_PUBLIC_BASE_URL: 'http://127.0.0.1:9000/bucket',
    };
    for (const ENV_NAME of ['staging', 'development', 'test', ' staging ']) {
      expect(readUploadsConfig({ ...httpEnv, ENV_NAME })).toMatchObject({
        endpoint: 'http://127.0.0.1:9000',
      });
      expect(uploadsProductionHttpsViolations({ ...httpEnv, ENV_NAME })).toEqual([]);
    }
  });
  it('ENV_NAME outside staging, development and test requires https, including unset and blank', () => {
    const httpEnv = {
      ...httpsEnv,
      OSS_ENDPOINT: 'http://127.0.0.1:9000',
      OSS_PUBLIC_BASE_URL: 'http://127.0.0.1:9000/bucket',
    };
    for (const ENV_NAME of [
      undefined,
      '',
      '   ',
      'prod',
      'PROD',
      'Prod',
      'production',
      'prodx',
      'prod ',
    ]) {
      expect(readUploadsConfig({ ...httpEnv, ENV_NAME })).toBeUndefined();
      expect(uploadsProductionHttpsViolations({ ...httpEnv, ENV_NAME })).toEqual([
        'OSS_ENDPOINT',
        'OSS_PUBLIC_BASE_URL',
      ]);
      expect(readUploadsConfig({ ...httpsEnv, ENV_NAME })).toMatchObject({
        endpoint: 'https://oss-cn-hongkong.aliyuncs.com',
      });
    }
  });
});
