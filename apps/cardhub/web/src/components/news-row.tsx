import { Link } from 'react-router';
import type { Locale } from '@repo/shared';
import { formatNewsDate, type NewsListItem } from '../lib/news';
import { Artwork } from './artwork';

/** One article row: /news list and the home "最新资讯" block (CH-214 §3-3, §5-2). */
export function NewsRow({
  item,
  locale,
  titleLevel,
}: {
  item: NewsListItem;
  locale: Locale;
  titleLevel: 'h2' | 'h3';
}) {
  const Title = titleLevel;
  return (
    <Link
      to={`/news/${item.slug}`}
      className="flex scroll-mt-20 gap-4 rounded-md py-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
    >
      {item.coverUrl ? (
        <Artwork
          kind="series"
          src={item.coverUrl}
          slug={item.slug}
          name={item.title}
          decorative
          className="w-24 shrink-0 self-start rounded-md sm:w-40"
        />
      ) : null}
      <div className="min-w-0 flex-1 space-y-1">
        <Title className="text-lg font-semibold text-neutral-900 wrap-anywhere">{item.title}</Title>
        <p className="line-clamp-2 text-sm text-neutral-600 wrap-anywhere">{item.summary}</p>
        <p className="text-sm text-neutral-600">
          {item.publishedAt ? (
            <time dateTime={item.publishedAt}>{formatNewsDate(locale, item.publishedAt)}</time>
          ) : null}
          {item.publishedAt && item.category ? <span aria-hidden> · </span> : null}
          {item.category ? <span>{item.category.name}</span> : null}
        </p>
      </div>
    </Link>
  );
}
