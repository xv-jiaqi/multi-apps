import { normalizedCardNumber } from '../card-number-normalize';
import { CARD_NUMBER_MAX } from '../zod';

// Cross-platform timer: reference `globalThis.setTimeout` through a narrow
// declaration so this file compiles in environments that don't bundle DOM or
// Node type libraries (e.g. miniapp builds).
declare const setTimeout: (handler: () => void, timeout: number) => unknown;

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(() => resolve(), ms));
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

export type ResolvedArtwork = { kind: 'image'; src: string } | { kind: 'placeholder' };

export function resolveArtwork(url: string | null | undefined): ResolvedArtwork {
  const src = url?.trim();
  if (src && src.toLowerCase().startsWith('https://')) {
    return { kind: 'image', src };
  }
  return { kind: 'placeholder' };
}

const SLUG_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const TOPIC_SLUG_RANDOM_LENGTH = 10;

/** Shape of every topic slug created since CH-254. Older slugs keep their old shape. */
export const TOPIC_SLUG_PATTERN = /^topic-[a-z0-9]{10}$/;

/**
 * New topic slug: `topic-` plus 10 random lowercase letters or digits
 * (36^10 ≈ 3.7e15). It carries nothing from the title, so an edited or
 * blocked title never shows up in a URL or a notification link (CH-254 B).
 * The forum router still retries on a unique-constraint clash.
 *
 * Prefers `globalThis.crypto.getRandomValues` (browsers, Node 19+, Workers,
 * Tauri WebView) and falls back to `Math.random` for stripped-down miniapp
 * runtimes. Bytes ≥ 252 are redrawn so every character is equally likely.
 */
export function topicSlug(): string {
  const cryptoLike = (
    globalThis as unknown as {
      crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array };
    }
  ).crypto;
  const limit = 256 - (256 % SLUG_ALPHABET.length);
  let random = '';
  while (random.length < TOPIC_SLUG_RANDOM_LENGTH) {
    if (cryptoLike?.getRandomValues) {
      const bytes = cryptoLike.getRandomValues(new Uint8Array(TOPIC_SLUG_RANDOM_LENGTH));
      for (const byte of bytes) {
        if (byte < limit && random.length < TOPIC_SLUG_RANDOM_LENGTH) {
          random += SLUG_ALPHABET[byte % SLUG_ALPHABET.length];
        }
      }
    } else {
      random += SLUG_ALPHABET[Math.floor(Math.random() * SLUG_ALPHABET.length)];
    }
  }
  return `topic-${random}`;
}

export const CARD_RARITY_VALUES = ['common', 'rare', 'epic', 'legendary'] as const;
export type CardRarity = (typeof CARD_RARITY_VALUES)[number];

export type CardSearchParseErrorReason = 'unknownPrefix' | 'invalidRarity';
export type CardSearchIgnoredReason = 'invalidYear' | 'cardNumberTooLong';
export type CardSearchIgnored = {
  reason: CardSearchIgnoredReason;
  token: string;
};
export type CardSearchHint = {
  reason: CardSearchParseErrorReason | CardSearchIgnoredReason;
  token: string;
};
export type CardSearchParseResult =
  | {
      ok: true;
      rarity?: CardRarity;
      seriesSlug?: string;
      /** Normalized card number (`c:`). Absent when the prefix was not used. */
      cardNumber?: string;
      /** Series release year (`y:`), including 0 from `y:0000`. */
      releaseYear?: number;
      /** First ignored `c:` / `y:` token. The rest of the query still matches. */
      ignored?: CardSearchIgnored;
      includeGroups: string[][];
      excludeTerms: string[];
    }
  | {
      ok: false;
      reason: CardSearchParseErrorReason;
      token: string;
    };

const SILENT_INCOMPLETE_PREFIXES = new Set(['r', 's', 'c', 'y']);
const RELEASE_YEAR = /^[0-9]{4}$/;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function rememberIgnored(
  ignored: CardSearchIgnored | undefined,
  next: CardSearchIgnored,
): CardSearchIgnored {
  return ignored ?? next;
}

function appendNameToken(groups: string[][], token: string): void {
  if (groups.length === 0) groups.push([]);
  groups[groups.length - 1]!.push(token);
}

export function parseCardSearchQuery(query: string): CardSearchParseResult {
  const tokens = query
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);

  let rarity: CardRarity | undefined;
  let seriesSlug: string | undefined;
  let cardNumber: string | undefined;
  let releaseYear: number | undefined;
  let ignored: CardSearchIgnored | undefined;
  let sawCardNumber = false;
  let sawReleaseYear = false;
  const includeGroups: string[][] = [[]];
  const excludeTerms: string[] = [];

  for (const rawToken of tokens) {
    if (rawToken === 'OR') {
      if (includeGroups[includeGroups.length - 1]!.length > 0) {
        includeGroups.push([]);
      }
      continue;
    }

    const token = rawToken.trim();
    const prefixMatch = token.match(/^([A-Za-z]+):(.+)$/);
    const incompletePrefixMatch = token.match(/^([A-Za-z]+):$/);

    if (incompletePrefixMatch) {
      const prefix = incompletePrefixMatch[1]!.toLowerCase();
      if (SILENT_INCOMPLETE_PREFIXES.has(prefix)) continue;
      return { ok: false, reason: 'unknownPrefix', token };
    }

    if (prefixMatch) {
      const prefix = prefixMatch[1]!.toLowerCase();
      const value = prefixMatch[2]!;
      if (prefix === 'r') {
        if (!CARD_RARITY_VALUES.some((item) => item === value)) {
          return { ok: false, reason: 'invalidRarity', token };
        }
        if (!rarity) {
          const matched = CARD_RARITY_VALUES.find((item) => item === value);
          if (matched) rarity = matched;
        }
        continue;
      }
      if (prefix === 's') {
        if (!seriesSlug && SLUG_PATTERN.test(value)) {
          seriesSlug = value;
        }
        continue;
      }
      if (prefix === 'c') {
        if (sawCardNumber) continue;
        const trimmed = value.trim();
        if (trimmed.length === 0) continue;
        sawCardNumber = true;
        if (trimmed.length > CARD_NUMBER_MAX) {
          ignored = rememberIgnored(ignored, { reason: 'cardNumberTooLong', token: rawToken });
          continue;
        }
        const normalized = normalizedCardNumber(trimmed);
        if (normalized) cardNumber = normalized;
        continue;
      }
      if (prefix === 'y') {
        if (sawReleaseYear) continue;
        const trimmed = value.trim();
        if (trimmed.length === 0) continue;
        sawReleaseYear = true;
        if (RELEASE_YEAR.test(trimmed)) {
          releaseYear = Number(trimmed);
        } else {
          ignored = rememberIgnored(ignored, { reason: 'invalidYear', token: rawToken });
        }
        continue;
      }
      if (/^[A-Za-z]+$/.test(prefix)) {
        return { ok: false, reason: 'unknownPrefix', token };
      }
    }

    if (/^[A-Za-z]+[<>=]/.test(token)) {
      return { ok: false, reason: 'unknownPrefix', token };
    }

    if (token.startsWith('-') && token.length > 1) {
      excludeTerms.push(token.slice(1));
      continue;
    }

    appendNameToken(includeGroups, token);
  }

  return {
    ok: true,
    ...(rarity ? { rarity } : {}),
    ...(seriesSlug ? { seriesSlug } : {}),
    ...(cardNumber ? { cardNumber } : {}),
    ...(releaseYear !== undefined ? { releaseYear } : {}),
    ...(ignored ? { ignored } : {}),
    includeGroups: includeGroups.filter((group) => group.length > 0),
    excludeTerms,
  };
}

/** Hint for the search box. Invalid `c:` / `y:` stay on an otherwise ok parse. */
export function cardSearchHint(parsed: CardSearchParseResult): CardSearchHint | null {
  if (!parsed.ok) return { reason: parsed.reason, token: parsed.token };
  if (parsed.ignored) return parsed.ignored;
  return null;
}

export function hasCardSearchConditions(
  parsed: Extract<CardSearchParseResult, { ok: true }>,
): boolean {
  return (
    Boolean(parsed.rarity) ||
    Boolean(parsed.seriesSlug) ||
    Boolean(parsed.cardNumber) ||
    parsed.releaseYear !== undefined ||
    parsed.includeGroups.length > 0 ||
    parsed.excludeTerms.length > 0
  );
}

const BARE_CARD_NUMBER = /^[0-9]+(?:[-/][0-9]+)?$/;

/**
 * CH-241 §2: a bare word that is all digits (`025`), or digits joined by one
 * `-` or `/` (`25-07`, `025/165`), also matches the card number exactly.
 * Returns the `cardNumberNormalized` key (same as `c:`), or null when the word
 * only matches names. Letter card numbers (`B`, `DAR`) stay on `c:` so they do
 * not collide with names like `ex`. The word itself stays in `includeGroups`;
 * the server ORs the name match with this key.
 */
export function bareCardNumberTerm(term: string): string | null {
  if (term.length > CARD_NUMBER_MAX || !BARE_CARD_NUMBER.test(term)) return null;
  return normalizedCardNumber(term);
}

/**
 * CH-241 §1: relevance tiers compare names with the first positive bare word
 * (first word of the first OR group). Undefined when the query has none.
 */
export function relevanceSearchTerm(
  parsed: Extract<CardSearchParseResult, { ok: true }>,
): string | undefined {
  return parsed.includeGroups[0]?.[0];
}

export function shouldRequestCardSearchQuery(query: string): boolean {
  const parsed = parseCardSearchQuery(query);
  return parsed.ok && hasCardSearchConditions(parsed);
}

export function markdownToPlainText(markdown: string, maxLength: number): string {
  if (maxLength <= 0) return '';

  const source = Array.from(markdown).slice(0, 2000).join('');
  const lines: string[] = [];
  let fence: '```' | '~~~' | null = null;
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trimStart();
    if (fence) {
      if (trimmed.startsWith(fence)) fence = null;
      continue;
    }
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      fence = trimmed.startsWith('```') ? '```' : '~~~';
      continue;
    }
    if (/^(?: {4}|\t)/.test(line)) continue;
    if (/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*$/.test(line)) continue;
    lines.push(line);
  }

  const plain = lines
    .join('\n')
    // Images and raw HTML do not contribute to forum list summaries.
    .replace(/!\[[^\]\n]{0,200}]\([^)\n]{0,500}\)/g, ' ')
    .replace(/<((?:https?:\/\/|mailto:)[^>\s]{0,500})>/g, '$1')
    .replace(
      /<[A-Za-z][A-Za-z0-9-]*(?:\s[^>\n]{0,200})?>[^<\n]{0,1000}<\/[A-Za-z][A-Za-z0-9-]*>/g,
      ' ',
    )
    .replace(/<\/?[A-Za-z][^>\n]{0,200}>/g, ' ')
    // Keep useful inline text while stripping Markdown delimiters.
    .replace(/\[([^\]\n]{1,500})]\([^)\n]{0,500}\)/g, '$1')
    .replace(/`([^`\n]{1,500})`/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/(^|\s)[-*+]\s+\[[ xX]\]\s+/g, ' ')
    .replace(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/\[[ xX]\]\s+/g, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/(^|[\s([{"'])\*([^*\s][^*\n]*?)\*(?=$|[\s)\]}.,!?;:'"])/g, '$1$2')
    .replace(/(^|[\s([{"'])_([^_\s][^_\n]*?)_(?=$|[\s)\]}.,!?;:'"])/g, '$1$2')
    .replace(/~~([^~\n]+)~~/g, '$1')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!plain) return '';

  const chars = Array.from(plain);
  if (chars.length <= maxLength) return plain;
  return `${chars.slice(0, maxLength).join('').trimEnd()}…`;
}
