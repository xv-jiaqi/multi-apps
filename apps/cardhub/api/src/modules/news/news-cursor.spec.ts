import { NEWS_CURSOR_MAX } from '@repo/shared';
import { decodeNewsCursor, encodeNewsCursor } from './news-cursor';

const ID = '00000000-0000-4000-8000-000000000001';

describe('news cursor', () => {
  it('round-trips publishedAt and id and fits the shared cap', () => {
    const point = { publishedAt: new Date('2026-12-17T08:00:00.123Z'), id: ID };
    const cursor = encodeNewsCursor(point);
    expect(cursor.length).toBeLessThanOrEqual(NEWS_CURSOR_MAX);
    expect(decodeNewsCursor(cursor)).toEqual(point);
  });

  it.each([
    ['not base64url', 'a+b'],
    ['no separator', Buffer.from('2026-12-17T08:00:00.000Z').toString('base64url')],
    ['bad id', Buffer.from('2026-12-17T08:00:00.000Z|x').toString('base64url')],
    ['bad instant', Buffer.from(`2026-13-40T08:00:00.000Z|${ID}`).toString('base64url')],
    [
      'non-canonical padding',
      `${Buffer.from(`2026-12-17T08:00:00.000Z|${ID}`).toString('base64url')}=`,
    ],
    ['too long', 'a'.repeat(NEWS_CURSOR_MAX + 1)],
  ])('rejects %s', (_label, cursor) => {
    expect(decodeNewsCursor(cursor)).toBeNull();
  });
});
