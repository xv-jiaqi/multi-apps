import { nextPublishedAt } from './news.router';

const FIRST = new Date('2026-12-01T00:00:00.000Z');
const NOW = new Date('2026-12-17T08:00:00.000Z');

describe('nextPublishedAt', () => {
  it('stamps the first publish', () => {
    expect(nextPublishedAt({ stored: null, status: 'PUBLISHED', now: NOW })).toEqual(NOW);
  });

  it('leaves a never-published draft without a date', () => {
    expect(nextPublishedAt({ stored: null, status: 'DRAFT', now: NOW })).toBeNull();
  });

  it('keeps the first date on edit, on a move back to DRAFT, and on republish', () => {
    expect(nextPublishedAt({ stored: FIRST, status: 'PUBLISHED', now: NOW })).toEqual(FIRST);
    expect(nextPublishedAt({ stored: FIRST, status: 'DRAFT', now: NOW })).toEqual(FIRST);
  });
});
