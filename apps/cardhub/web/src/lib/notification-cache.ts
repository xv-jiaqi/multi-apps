import type { QueryClient } from '@tanstack/react-query';

let client: QueryClient | null = null;

export function bindNotificationQueryClient(next: QueryClient): void {
  client = next;
}

/** Release `previous` only if it is still the bound client (a newer mount may have replaced it). */
export function unbindNotificationQueryClient(previous: QueryClient): void {
  if (client === previous) client = null;
}

export function clearNotificationCache(): void {
  client?.removeQueries({
    predicate: (query) => {
      const head = query.queryKey[0];
      return Array.isArray(head) && head[0] === 'notifications';
    },
  });
}
