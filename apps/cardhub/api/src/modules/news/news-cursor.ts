import { NEWS_CURSOR_MAX } from '@repo/shared';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export type NewsCursorPoint = {
  publishedAt: Date;
  id: string;
};

/**
 * Opaque keyset cursor for news.list: base64url of the ISO publishedAt, "|",
 * and the id. A deleted or unpublished row still marks a position.
 */
export function encodeNewsCursor(point: NewsCursorPoint): string {
  return Buffer.from(`${point.publishedAt.toISOString()}|${point.id}`, 'utf8').toString(
    'base64url',
  );
}

export function decodeNewsCursor(cursor: string): NewsCursorPoint | null {
  if (cursor.length < 1 || cursor.length > NEWS_CURSOR_MAX) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
  const text = Buffer.from(cursor, 'base64url').toString('utf8');
  if (Buffer.from(text, 'utf8').toString('base64url') !== cursor) return null;
  const separator = text.indexOf('|');
  if (separator < 0) return null;
  const instant = text.slice(0, separator);
  const id = text.slice(separator + 1);
  if (!ISO_INSTANT.test(instant) || !UUID_PATTERN.test(id)) return null;
  const publishedAt = new Date(instant);
  if (Number.isNaN(publishedAt.getTime()) || publishedAt.toISOString() !== instant) return null;
  return { publishedAt, id };
}
