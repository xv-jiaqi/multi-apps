import { cn } from '@repo/ui-web';
import { Artwork } from './artwork';

export function isHttpsImageUrl(src: string | null | undefined): src is string {
  return src?.trim().toLowerCase().startsWith('https://') ?? false;
}

export function CardThumb({
  src,
  slug,
  width,
  onError,
  alt,
  exactAlt = false,
}: {
  src?: string | null;
  slug?: string | null;
  width: string;
  onError?: () => void;
  /** When set, the thumbnail is announced with this text instead of being decorative. */
  alt?: string;
  /** Use `alt` verbatim instead of wrapping it in artwork.cardAlt (208-40). */
  exactAlt?: boolean;
}) {
  return (
    <Artwork
      kind="card"
      src={src}
      slug={slug}
      name={alt ?? ''}
      decorative={alt === undefined}
      exactAlt={exactAlt}
      onError={onError}
      className={cn('shrink-0 rounded-sm', width)}
    />
  );
}
