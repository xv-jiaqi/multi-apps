import { observer } from 'mobx-react-lite';
import { t } from '@repo/shared';
import { useStores } from '../stores/root-store';

/** CH-253 §10: grey "under review" tag next to the author's own REVIEW topic title. */
export const ReviewTag = observer(function ReviewTag() {
  const { locale } = useStores();
  return (
    <span className="inline-flex shrink-0 items-center rounded-sm bg-neutral-100 px-2 py-0.5 text-xs font-medium text-neutral-600">
      {t(locale.locale, 'content.pendingReview')}
    </span>
  );
});
