import { describe, expect, it } from 'vitest';
import { redactBreadcrumb, redactEvent, redactPresignedUrls } from './sentry-client';

const signed =
  'https://bucket.oss.example.com/listing/u/1.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=deadbeef';

describe('Sentry redaction of presigned upload URLs (CH-208)', () => {
  it('drops the query of a presigned URL and leaves other URLs alone', () => {
    expect(redactPresignedUrls('PUT ' + signed + ' failed')).toBe(
      'PUT https://bucket.oss.example.com/listing/u/1.png?[redacted] failed',
    );
    expect(redactPresignedUrls('https://api.card-hub.app/trpc?batch=1')).toBe(
      'https://api.card-hub.app/trpc?batch=1',
    );
  });

  it('redacts the xhr breadcrumb URL', () => {
    const crumb = redactBreadcrumb({
      category: 'xhr',
      data: { method: 'PUT', url: signed, status_code: 403 },
    });
    expect(JSON.stringify(crumb)).not.toContain('deadbeef');
    expect(crumb.data?.url).toBe('https://bucket.oss.example.com/listing/u/1.png?[redacted]');
  });

  it('redacts breadcrumbs, messages and exception values of an error event', () => {
    const event = redactEvent({
      type: undefined,
      message: 'upload failed: ' + signed,
      breadcrumbs: [{ category: 'xhr', data: { url: signed } }],
      exception: { values: [{ type: 'Error', value: 'PUT ' + signed }] },
      extra: { uploadUrl: signed },
    });
    expect(JSON.stringify(event)).not.toContain('deadbeef');
    expect(JSON.stringify(event)).not.toContain('X-Amz-Signature');
  });
});
