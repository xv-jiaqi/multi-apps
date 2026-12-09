import { describe, expect, it } from 'vitest';
import { TOPIC_SLUG_PATTERN, resolveArtwork, topicSlug } from './index';

describe('topicSlug', () => {
  it('is topic- plus 10 lowercase letters or digits', () => {
    for (let i = 0; i < 200; i += 1) {
      expect(topicSlug()).toMatch(/^topic-[a-z0-9]{10}$/);
    }
  });

  it('matches the exported pattern', () => {
    expect(TOPIC_SLUG_PATTERN.test(topicSlug())).toBe(true);
    expect(TOPIC_SLUG_PATTERN.test('pikachu-deck-2026-abc123')).toBe(false);
  });

  it('does not repeat across many draws', () => {
    const seen = new Set(Array.from({ length: 2000 }, () => topicSlug()));
    expect(seen.size).toBe(2000);
  });
});

describe('resolveArtwork', () => {
  it('accepts trimmed https URLs only', () => {
    expect(resolveArtwork(' https://img.cardhub.test/card.webp ')).toEqual({
      kind: 'image',
      src: 'https://img.cardhub.test/card.webp',
    });
    expect(resolveArtwork('HTTPS://img.cardhub.test/card.webp')).toEqual({
      kind: 'image',
      src: 'HTTPS://img.cardhub.test/card.webp',
    });
  });

  it('rejects placeholder, empty, http, and data URLs', () => {
    expect(resolveArtwork('gradient:from-sky-200')).toEqual({ kind: 'placeholder' });
    expect(resolveArtwork('http://img.cardhub.test/card.webp')).toEqual({ kind: 'placeholder' });
    expect(resolveArtwork('data:image/png;base64,abc')).toEqual({ kind: 'placeholder' });
    expect(resolveArtwork('')).toEqual({ kind: 'placeholder' });
    expect(resolveArtwork(null)).toEqual({ kind: 'placeholder' });
  });
});
