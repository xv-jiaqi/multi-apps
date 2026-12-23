import type { Ref } from 'react';
import { RetryButton } from './retry-button';

const tradeListRetryClassName =
  'mt-3 rounded-md border border-danger-border-strong bg-card px-3 py-1 text-xs font-medium text-danger hover:bg-danger-soft-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';

/** Trade-list button classes plus min-h-6. Passed by the block-level error call sites. */
export const dataErrorRetryClassName =
  'mt-3 min-h-6 rounded-md border border-danger-border-strong bg-card px-3 py-1 text-xs font-medium text-danger hover:bg-danger-soft-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';

export function ErrorBox({
  title,
  retryLabel,
  retryingLabel,
  retrying = false,
  retry,
  headingAs = 'p',
  retryClassName = tradeListRetryClassName,
  retryRef,
  headingClassName = 'font-medium',
  role = 'alert',
  className,
  frame = true,
}: {
  title: string;
  retryLabel?: string;
  retryingLabel?: string;
  retrying?: boolean;
  retry?: () => void;
  headingAs?: 'p' | 'h1' | 'h2';
  retryClassName?: string;
  retryRef?: Ref<HTMLButtonElement>;
  /** Card detail passes the page-title size (CH-206 §1). */
  headingClassName?: string;
  /** Home blocks pass 'status' (CH-262 §8-2, §9); everywhere else stays alert (G-2). */
  role?: 'alert' | 'status';
  /** Replaces the default rounded-lg p-6 when the caller owns the frame (CH-262 §3). */
  className?: string;
  /**
   * false when a wrapper draws the frame: the hero error frame is two segments
   * (CH-262 §3-2), so this box keeps only the text colours.
   */
  frame?: boolean;
}) {
  const Heading = headingAs;
  const showRetry = retry != null && retryLabel != null && retryingLabel != null;
  return (
    <div
      role={role}
      className={`${frame ? 'border border-danger-border bg-danger-soft ' : ''}text-sm text-danger ${className ?? 'rounded-lg p-6'}`}
    >
      <Heading className={headingClassName}>{title}</Heading>
      {showRetry ? (
        <RetryButton
          ref={retryRef}
          retrying={retrying}
          label={retryLabel}
          retryingLabel={retryingLabel}
          onRetry={retry}
          className={retryClassName}
        />
      ) : null}
    </div>
  );
}
