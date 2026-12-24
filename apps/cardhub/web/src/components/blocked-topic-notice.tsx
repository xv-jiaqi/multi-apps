import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { observer } from 'mobx-react-lite';
import { Button } from '@repo/ui-web';
import { t } from '@repo/shared';
import { Breadcrumbs } from './breadcrumbs';
import { DeleteConfirmGroup } from './delete-confirm-group';
import { ErrorBox } from './error-box';
import { ForumSessionNotice } from './forum-session-notice';
import { PageMeta } from './page-meta';
import { trpc } from '../lib/trpc';
import { useStores } from '../stores/root-store';

/** CH-266 §8: why the author's own content was blocked; null when unknown. */
export type BlockedReason = 'text' | 'image' | 'text_and_image' | null | undefined;

/** CH-266 §3-2 / §4-3: the reason line, or null when the reason is unknown. */
function BlockedReasonLine({ reason, className }: { reason: BlockedReason; className: string }) {
  const { locale } = useStores();
  const tt = (key: string) => t(locale.locale, key);
  if (reason === 'text') return <p className={className}>{tt('forum.blocked.reason.text')}</p>;
  if (reason === 'image') return <p className={className}>{tt('forum.blocked.reason.image')}</p>;
  if (reason === 'text_and_image') {
    return <p className={className}>{tt('forum.blocked.reason.textAndImage')}</p>;
  }
  return null;
}

export const BlockedReasonLineObserved = observer(BlockedReasonLine);

/**
 * CH-253 §2 and CH-266 §3: author's own blocked topic on the detail and edit
 * pages. Renders inside PageShell; does not wrap PageShell itself.
 */
export const BlockedTopicNotice = observer(function BlockedTopicNotice({
  topicId,
  blockedReason,
  showSessionNotice = false,
}: {
  topicId: string;
  blockedReason?: BlockedReason;
  showSessionNotice?: boolean;
}) {
  const { locale, session } = useStores();
  const tt = (key: string) => t(locale.locale, key);
  const navigate = useNavigate();
  const utils = trpc.useUtils();
  const [confirming, setConfirming] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [restoreFocus, setRestoreFocus] = useState(false);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const deleteTopic = trpc.forum.topics.delete.useMutation({
    async onSuccess() {
      await utils.forum.topics.list.invalidate();
      navigate('/forum', { replace: true, state: { notice: 'topicDeleted' } });
    },
    async onError(err) {
      if (err.data?.code === 'NOT_FOUND') {
        await utils.forum.topics.list.invalidate();
        navigate('/forum', { replace: true, state: { notice: 'topicDeleted' } });
        return;
      }
      setDeleteError(tt('forum.detail.deleteFailed'));
    },
  });

  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
  }, [confirming]);

  useEffect(() => {
    if (!restoreFocus || confirming) return;
    deleteButtonRef.current?.focus();
    setRestoreFocus(false);
  }, [restoreFocus, confirming]);

  return (
    <>
      <PageMeta title={tt('forum.blocked.crumb')} noindex />
      <div className="space-y-4">
        <Breadcrumbs
          items={[
            { label: tt('breadcrumb.home'), to: '/' },
            { label: tt('forum.list.title'), to: '/forum' },
            { label: tt('forum.blocked.crumb') },
          ]}
        />
        {showSessionNotice ? <ForumSessionNotice /> : null}
        <ErrorBox headingAs="h1" title={tt('content.blocked')} />
        <BlockedReasonLineObserved
          reason={blockedReason}
          className="text-sm text-muted wrap-anywhere"
        />
        <p className="text-sm text-muted wrap-anywhere">{tt('forum.blocked.hint')}</p>
        {confirming ? (
          <DeleteConfirmGroup
            label={tt('forum.detail.confirmDelete')}
            dangerLabel={
              deleteTopic.isPending ? tt('forum.detail.deleting') : tt('forum.detail.delete')
            }
            cancelLabel={tt('forum.detail.deleteCancel')}
            disabled={deleteTopic.isPending}
            cancelRef={cancelRef}
            onConfirm={() => deleteTopic.mutate({ id: topicId })}
            onCancel={() => {
              setConfirming(false);
              setDeleteError('');
              setRestoreFocus(true);
            }}
          />
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <button
              ref={deleteButtonRef}
              type="button"
              onClick={() => {
                setDeleteError('');
                setConfirming(true);
              }}
              className="min-h-6 rounded-md border border-danger-border px-2 py-1 text-xs text-danger hover:bg-danger-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-50"
            >
              {tt('forum.detail.delete')}
            </button>
            {session.isBanned ? null : (
              <Button asChild variant="outline">
                <Link to="/forum/new">{tt('forum.list.newTopic')}</Link>
              </Button>
            )}
          </div>
        )}
        {deleteError ? (
          <p
            role="alert"
            className="mt-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
          >
            {deleteError}
          </p>
        ) : null}
      </div>
    </>
  );
});
