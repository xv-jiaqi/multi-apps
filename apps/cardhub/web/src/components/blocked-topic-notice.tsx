import { Link } from 'react-router';
import { observer } from 'mobx-react-lite';
import { Button } from '@repo/ui-web';
import { t } from '@repo/shared';
import { Breadcrumbs } from './breadcrumbs';
import { ErrorBox } from './error-box';
import { ForumSessionNotice } from './forum-session-notice';
import { PageMeta } from './page-meta';
import { useStores } from '../stores/root-store';

/**
 * CH-253 §2: author's own blocked topic on the detail and edit pages.
 * Renders inside PageShell; does not wrap PageShell itself.
 */
export const BlockedTopicNotice = observer(function BlockedTopicNotice({
  showSessionNotice = false,
}: {
  showSessionNotice?: boolean;
}) {
  const { locale, session } = useStores();
  const tt = (key: string) => t(locale.locale, key);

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
        <p className="text-sm text-muted wrap-anywhere">{tt('forum.blocked.hint')}</p>
        {session.isBanned ? null : (
          <Button asChild variant="outline">
            <Link to="/forum/new">{tt('forum.list.newTopic')}</Link>
          </Button>
        )}
      </div>
    </>
  );
});
