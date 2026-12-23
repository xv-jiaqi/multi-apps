import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@repo/trpc-contract';
import { formatCatalogDate } from './catalog-taxonomy';
import { shanghaiToday } from './shanghai-date';

type Outputs = inferRouterOutputs<AppRouter>;
export type NewsListItem = Outputs['news']['list']['items'][number];
export type NewsArticle = Outputs['news']['bySlug'];

/** Publish day in Asia/Shanghai: zh "2026年12月17日", en "Dec 17, 2026" (CH-214 §3-4). */
export function formatNewsDate(locale: string, iso: string): string {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return iso;
  return formatCatalogDate(locale, shanghaiToday(instant));
}

/** tRPC NOT_FOUND, read off the client error without trusting its shape. */
export function isNotFoundError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('data' in error)) return false;
  const data = (error as { data?: unknown }).data;
  return (
    typeof data === 'object' && data !== null && (data as { code?: unknown }).code === 'NOT_FOUND'
  );
}
