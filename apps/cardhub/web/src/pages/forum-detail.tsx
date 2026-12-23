import { observer } from 'mobx-react-lite';
import { useModerationFocusFallback } from '../lib/moderation-focus';
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { Pin } from 'lucide-react';
import { Button, Card, CardContent, CardHeader } from '@repo/ui-web';
import { appErrorMessage, fieldErrorMessage, replyBodySchema, t } from '@repo/shared';
import { DeleteReasonField } from '../components/delete-reason-field';
import { PageShell } from '../components/page-shell';
import { Breadcrumbs } from '../components/breadcrumbs';
import { MarkdownView } from '../components/markdown-view';
import { ReportButton } from '../components/report-button';
import { PageMeta } from '../components/page-meta';
import { useStores } from '../stores/root-store';
import { useAppMutationError } from '../lib/app-mutation-error';
import { BannedNotice } from '../components/banned-notice';
import { HashTargetNotice } from '../components/hash-target-notice';
import { ForumSessionNotice, useForumSessionNoticeHere } from '../components/forum-session-notice';
import { BlockedTopicNotice } from '../components/blocked-topic-notice';
import { ReviewTag } from '../components/review-tag';
import { discardForumDraft, saveReplyDraft, peekReplyDraft } from '../lib/forum-draft';
import { isSessionInvalidError, subscribeSessionExpired } from '../lib/session-expiry';
import {
  illegalHashTarget,
  illegalParentId,
  parseHashTarget,
  revealElement,
} from '../lib/hash-target';
import { describedBy } from '../lib/aria';
import { trpc } from '../lib/trpc';

interface TopicReply {
  id: string;
  body: string;
  createdAt: string;
  author: { id: string; username: string };
  safetyStatus: 'pass' | 'review' | 'risky' | 'unchecked';
}

type ConfirmingDelete = { kind: 'topic' } | { kind: 'reply'; id: string };
type DeleteFocusTarget = { kind: 'topic' } | { kind: 'reply'; id: string };
type DeleteError =
  | { kind: 'topic'; message: string }
  | { kind: 'reply'; id: string; message: string };

function mergeReplies(replies: TopicReply[]): TopicReply[] {
  const byId = new Map<string, TopicReply>();
  for (const reply of replies) {
    if (!byId.has(reply.id)) byId.set(reply.id, reply);
  }
  return [...byId.values()].sort((left, right) => {
    const byTime = left.createdAt.localeCompare(right.createdAt);
    if (byTime !== 0) return byTime;
    return left.id.localeCompare(right.id);
  });
}

function fetchNextPageFailed(result: { isError?: boolean }): boolean {
  return result.isError === true;
}

export const ForumDetailPage = observer(function ForumDetailPage() {
  const { slug = '' } = useParams<{ slug: string }>();
  const { locale, session } = useStores();
  // Admin moderation controls follow CH-261 2-2: active admin, and only after
  // auth.me returned for this page load (only hidden -> shown).
  const canModerate = session.isActiveAdmin && session.sessionRefreshed;
  useModerationFocusFallback(canModerate);
  const navigate = useNavigate();
  const location = useLocation();
  const presentError = useAppMutationError();
  const tt = (key: string, vars?: Record<string, string | number>) => t(locale.locale, key, vars);

  const topicQuery = trpc.forum.topics.bySlug.useQuery({ slug }, { enabled: !!slug });
  const utils = trpc.useUtils();

  const [replyBody, setReplyBody] = useState('');
  const [replyError, setReplyError] = useState<string | null>(null);
  const [showLoadedReplyPages, setShowLoadedReplyPages] = useState(false);
  const [replyStatus, setReplyStatus] = useState({ message: '', visible: false });
  const [focusReplyId, setFocusReplyId] = useState<string | null>(null);
  const [pendingLoadedReplyFocusId, setPendingLoadedReplyFocusId] = useState<string | null>(null);
  const [restoreLoadMoreButtonFocus, setRestoreLoadMoreButtonFocus] = useState(false);
  const [pendingCreatedReplyId, setPendingCreatedReplyId] = useState<string | null>(null);
  const [autoLoadFailedReplyId, setAutoLoadFailedReplyId] = useState<string | null>(null);
  const [isRetryingReplies, setIsRetryingReplies] = useState(false);
  const [highlightedReplyId, setHighlightedReplyId] = useState<string | null>(null);
  const [anchoredReplies, setAnchoredReplies] = useState<TopicReply[]>([]);
  const [hashMissing, setHashMissing] = useState(false);
  const [hashInComments, setHashInComments] = useState(false);
  const [hashRevealId, setHashRevealId] = useState<string | null>(null);
  const hashAttempt = useRef<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<ConfirmingDelete | null>(null);
  const [restoreDeleteFocus, setRestoreDeleteFocus] = useState<DeleteFocusTarget | null>(null);
  const [deleteError, setDeleteError] = useState<DeleteError | null>(null);
  const [topicNotice, setTopicNotice] = useState('');
  const [topicError, setTopicError] = useState('');
  const [showEditAction, setShowEditAction] = useState(false);
  const [restorePinFocus, setRestorePinFocus] = useState(false);
  const replyRefs = useRef(new Map<string, HTMLLIElement>());
  const replyDeleteButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const topicDeleteButtonRef = useRef<HTMLButtonElement>(null);
  const cancelDeleteButtonRef = useRef<HTMLButtonElement>(null);
  const replyStatusRef = useRef<HTMLParagraphElement>(null);
  const loadMoreButtonRef = useRef<HTMLButtonElement>(null);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const editLinkRef = useRef<HTMLAnchorElement>(null);
  const pinButtonRef = useRef<HTMLButtonElement>(null);
  const topicNoticeRef = useRef<HTMLParagraphElement>(null);
  // CH-226 §6/§7: silent sign-out notice, reply draft, restored-draft line.
  const sessionNoticeShown = useForumSessionNoticeHere();
  const sessionNoticeRef = useRef<HTMLParagraphElement>(null);
  const replyFormRef = useRef<HTMLFormElement>(null);
  const replyBodyRef = useRef<HTMLTextAreaElement>(null);
  const restoredLineId = useId();
  const [replyRestored, setReplyRestored] = useState<{ id: number; text: string } | null>(null);
  const [focusRestoredReply, setFocusRestoredReply] = useState(false);
  const [focusSessionNotice, setFocusSessionNotice] = useState(false);
  // Who typed the reply. Kept from render so an expiry listener that runs
  // after signOut() still knows (§7-3 userId).
  const draftUserIdRef = useRef<string | null>(null);
  if (session.user) draftUserIdRef.current = session.user.id;
  const replyBodyValueRef = useRef(replyBody);
  replyBodyValueRef.current = replyBody;
  const loadedTopicIdRef = useRef<string | null>(null);
  loadedTopicIdRef.current = topicQuery.data?.id ?? null;
  const discardReplyDraft = () => {
    const topicIdNow = loadedTopicIdRef.current;
    if (topicIdNow) discardForumDraft({ kind: 'reply', topicId: topicIdNow });
  };

  // Valid UUID placeholder keeps the query input shape stable while `enabled`
  // prevents requests before the topic has loaded.
  const topicId = topicQuery.data?.id ?? '00000000-0000-0000-0000-000000000000';
  const replyNextCursor = topicQuery.data?.replyNextCursor ?? null;
  const repliesQuery = trpc.forum.replies.list.useInfiniteQuery(
    { topicId, limit: 20 },
    {
      enabled: showLoadedReplyPages && !!replyNextCursor,
      initialCursor: replyNextCursor ?? undefined,
      getNextPageParam: (last) => last.nextCursor ?? undefined,
    },
  );

  const hiddenLoadedReplies = useMemo(
    () => mergeReplies(repliesQuery.data?.pages.flatMap((page) => page.items) ?? []),
    [repliesQuery.data],
  );
  const visibleReplies = useMemo(() => {
    const inlineReplies = (topicQuery.data?.replies ?? []) as TopicReply[];
    return mergeReplies([
      ...inlineReplies,
      ...(showLoadedReplyPages ? hiddenLoadedReplies : []),
      ...anchoredReplies,
    ]);
  }, [anchoredReplies, hiddenLoadedReplies, showLoadedReplyPages, topicQuery.data?.replies]);

  function clearDeleteState() {
    setDeleteError(null);
    setReplyStatus((current) => (current.visible ? { message: '', visible: false } : current));
  }

  function clearTopicFeedback() {
    setTopicNotice('');
    setTopicError('');
    clearDeleteState();
  }

  function focusDeleteButton(target: DeleteFocusTarget) {
    setRestoreDeleteFocus(target);
  }

  function removeReplyFromCache(replyId: string) {
    const currentReplies = visibleReplies;
    const deletedIndex = currentReplies.findIndex((reply) => reply.id === replyId);
    const previousReplyId =
      deletedIndex > 0 ? (currentReplies[deletedIndex - 1]?.id ?? null) : null;
    const moveCursor = (cursor: string | null | undefined) =>
      cursor === replyId ? previousReplyId : cursor;

    utils.forum.topics.bySlug.setData({ slug }, (current) => {
      if (!current) return current;
      const replyExists = current.replies.some((reply) => reply.id === replyId);
      // Decrement only when this reply is on the inline page or an already
      // loaded page. One that is in neither cannot be deleted from this view,
      // so the displayed count stays unchanged.
      const nextCount =
        replyExists || deletedIndex >= 0 ? Math.max(0, current.replyCount - 1) : current.replyCount;
      return {
        ...current,
        replyCount: nextCount,
        replies: current.replies.filter((reply) => reply.id !== replyId),
        replyNextCursor: moveCursor(current.replyNextCursor) ?? null,
      };
    });

    utils.forum.replies.list.setInfiniteData({ topicId, limit: 20 }, (current) => {
      if (!current) return current;
      const movePageParam = (pageParam: string | null) =>
        pageParam === replyId ? previousReplyId : pageParam;
      return {
        ...current,
        pages: current.pages.map((page) => {
          const originalItems = page.items as TopicReply[];
          const indexInPage = originalItems.findIndex((reply) => reply.id === replyId);
          const previousInPage =
            indexInPage > 0 ? (originalItems[indexInPage - 1]?.id ?? null) : previousReplyId;
          return {
            ...page,
            items: originalItems.filter((reply) => reply.id !== replyId),
            nextCursor: page.nextCursor === replyId ? previousInPage : page.nextCursor,
          };
        }),
        pageParams: current.pageParams.map(movePageParam),
      };
    });
  }

  const createReply = trpc.forum.replies.create.useMutation({
    async onSuccess(created) {
      discardReplyDraft();
      setReplyRestored(null);
      setReplyBody('');
      setReplyError(null);
      clearDeleteState();
      setShowLoadedReplyPages(true);
      setPendingCreatedReplyId(created.id);
      setFocusReplyId(created.id);
      setAutoLoadFailedReplyId(null);
      await Promise.all([
        utils.forum.topics.bySlug.invalidate({ slug }),
        utils.forum.replies.list.invalidate({ topicId }),
      ]);
    },
    onError(err) {
      // §7-7: a failure that is not an expired session keeps the text in the form.
      if (!isSessionInvalidError(err)) discardReplyDraft();
      const message = presentError(err);
      if (message) setReplyError(message);
    },
  });

  // §7-4b and §6-6: when the session ends without a submit, keep what was
  // typed, and if the reply form held focus, hand focus to the notice that
  // replaces it so it does not fall to <body>.
  useEffect(
    () =>
      subscribeSessionExpired(() => {
        const topicIdNow = loadedTopicIdRef.current;
        const userId = draftUserIdRef.current;
        if (topicIdNow && userId) {
          saveReplyDraft({
            target: { kind: 'reply', topicId: topicIdNow },
            userId,
            draft: { body: replyBodyValueRef.current },
          });
        }
        const form = replyFormRef.current;
        if (form && form.contains(document.activeElement)) setFocusSessionNotice(true);
      }),
    [],
  );

  useEffect(() => {
    if (!focusSessionNotice || !sessionNoticeShown) return;
    sessionNoticeRef.current?.focus();
    setFocusSessionNotice(false);
  }, [focusSessionNotice, sessionNoticeShown]);

  // §7-5 / §7-10 (c): decided during render, once per topic and user, so the
  // reply box's first frame already holds the draft. Read only here; the key
  // is removed in the effect below. Banned users get no form, so it goes.
  const restoreTopicId = topicQuery.data?.id;
  const restoreUserId = session.user?.id;
  const replyFormShown = session.isAuthenticated && !session.isBanned;
  const [replyRestorePass, setReplyRestorePass] = useState<{
    topicId: string;
    userId: string;
  } | null>(null);
  if (
    restoreTopicId &&
    restoreUserId &&
    (replyRestorePass?.topicId !== restoreTopicId || replyRestorePass.userId !== restoreUserId)
  ) {
    setReplyRestorePass({ topicId: restoreTopicId, userId: restoreUserId });
    const restore = replyFormShown
      ? peekReplyDraft({
          target: { kind: 'reply', topicId: restoreTopicId },
          userId: restoreUserId,
        })
      : null;
    if (restore?.kind === 'restored') {
      setReplyBody(restore.draft.body);
      setReplyRestored({ id: Date.now(), text: t(locale.locale, 'forum.draft.restored') });
      setFocusRestoredReply(true);
    }
  }
  const decidedReplyTopicId = replyRestorePass?.topicId;
  const decidedReplyUserId = replyRestorePass?.userId;
  useEffect(() => {
    if (decidedReplyTopicId) discardForumDraft({ kind: 'reply', topicId: decidedReplyTopicId });
  }, [decidedReplyTopicId, decidedReplyUserId]);

  useEffect(() => {
    if (!focusRestoredReply) return;
    const field = replyBodyRef.current;
    if (!field) return;
    field.focus();
    setFocusRestoredReply(false);
  }, [focusRestoredReply, replyRestored]);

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
      const topic = topicQuery.data;
      const keepReason = canModerate && topic !== undefined && session.user?.id !== topic.author.id;
      setDeleteError({
        kind: 'topic',
        message:
          err.data?.code === 'FORBIDDEN'
            ? tt('forum.detail.deleteTopicForbidden')
            : tt('forum.detail.deleteFailed'),
      });
      if (keepReason) return;
      setConfirmingDelete(null);
      focusDeleteButton({ kind: 'topic' });
    },
  });

  const setPinned = trpc.forum.topics.setPinned.useMutation({
    async onSuccess(updated) {
      setTopicError('');
      setTopicNotice(updated.pinned ? tt('forum.detail.pinned') : tt('forum.detail.unpinned'));
      setRestorePinFocus(true);
      await Promise.all([
        utils.forum.topics.bySlug.invalidate({ slug }),
        utils.forum.topics.list.invalidate(),
      ]);
    },
    onError(err) {
      setTopicNotice('');
      setTopicError(
        err.data?.code === 'FORBIDDEN'
          ? tt('forum.detail.pinForbidden')
          : tt('forum.detail.pinFailed'),
      );
      setRestorePinFocus(true);
    },
  });

  const deleteReply = trpc.forum.replies.delete.useMutation({
    onSuccess(_data, variables) {
      removeReplyFromCache(variables.id);
      setConfirmingDelete(null);
      setDeleteError(null);
      setReplyStatus({ message: tt('forum.detail.replyDeleted'), visible: true });
    },
    onError(err, variables) {
      if (err.data?.code === 'NOT_FOUND') {
        removeReplyFromCache(variables.id);
        setConfirmingDelete(null);
        setDeleteError(null);
        return;
      }
      const reply = visibleReplies.find((item) => item.id === variables.id);
      const keepReason = canModerate && reply !== undefined && session.user?.id !== reply.author.id;
      setDeleteError({
        kind: 'reply',
        id: variables.id,
        message:
          err.data?.code === 'FORBIDDEN'
            ? tt('forum.detail.deleteReplyForbidden')
            : tt('forum.detail.deleteFailed'),
      });
      if (keepReason) return;
      setConfirmingDelete(null);
      focusDeleteButton({ kind: 'reply', id: variables.id });
    },
  });

  // Reply rows are memoized. These wrappers stay stable so typing a reply
  // does not re-render every row (and re-parse its Markdown) on each key.
  // The latest closures are stored after commit, not during render, so a
  // discarded concurrent render cannot publish its handlers.
  const replyActionsRef = useRef({
    askDelete(_replyId: string) {},
    confirmDelete(_replyId: string, _reason?: string) {},
    cancelDelete(_replyId: string) {},
  });
  useLayoutEffect(() => {
    replyActionsRef.current = {
      askDelete(replyId) {
        clearDeleteState();
        setConfirmingDelete({ kind: 'reply', id: replyId });
      },
      confirmDelete(replyId, reason) {
        deleteReply.mutate(reason ? { id: replyId, reason } : { id: replyId });
      },
      cancelDelete(replyId) {
        setConfirmingDelete(null);
        focusDeleteButton({ kind: 'reply', id: replyId });
      },
    };
  });
  const askDeleteReply = useCallback((replyId: string) => {
    replyActionsRef.current.askDelete(replyId);
  }, []);
  const confirmDeleteReply = useCallback((replyId: string, reason?: string) => {
    replyActionsRef.current.confirmDelete(replyId, reason);
  }, []);
  const cancelDeleteReply = useCallback((replyId: string) => {
    replyActionsRef.current.cancelDelete(replyId);
  }, []);

  useEffect(() => {
    setShowLoadedReplyPages(false);
    setReplyStatus({ message: '', visible: false });
    setFocusReplyId(null);
    setPendingCreatedReplyId(null);
    setAutoLoadFailedReplyId(null);
    setIsRetryingReplies(false);
    setHighlightedReplyId(null);
    setConfirmingDelete(null);
    setRestoreDeleteFocus(null);
    setDeleteError(null);
    setPendingLoadedReplyFocusId(null);
    setRestoreLoadMoreButtonFocus(false);
    void utils.forum.replies.list.reset({ topicId, limit: 20 });
    // `utils` is intentionally omitted. tRPC v11 useUtils() is referentially
    // stable; including it reset loaded reply pages whenever a render handed
    // back a new utils object (the forum-detail test mock does that).
  }, [topicId]);

  useEffect(() => {
    if (!confirmingDelete) return;
    cancelDeleteButtonRef.current?.focus();
  }, [confirmingDelete]);

  useEffect(() => {
    if (!restoreDeleteFocus || confirmingDelete) return;
    if (restoreDeleteFocus.kind === 'topic') {
      topicDeleteButtonRef.current?.focus();
    } else {
      replyDeleteButtonRefs.current.get(restoreDeleteFocus.id)?.focus();
    }
    setRestoreDeleteFocus(null);
  }, [confirmingDelete, restoreDeleteFocus, visibleReplies]);

  useEffect(() => {
    if (replyStatus.visible) {
      replyStatusRef.current?.focus();
    }
  }, [replyStatus.visible, replyStatus.message]);

  useEffect(() => {
    if (!restorePinFocus || setPinned.isPending) return;
    pinButtonRef.current?.focus();
    setRestorePinFocus(false);
  }, [restorePinFocus, setPinned.isPending]);

  useEffect(() => {
    const state = location.state as { notice?: string } | null;
    if (state?.notice !== 'topicEdited') return;
    setTopicError('');
    setTopicNotice(t(locale.locale, 'forum.detail.topicEdited'));
    window.setTimeout(() => topicNoticeRef.current?.focus(), 0);
    navigate('.', { replace: true, state: null });
  }, [location.state, locale.locale, navigate]);

  useEffect(() => {
    if (!focusReplyId) return;
    const node = replyRefs.current.get(focusReplyId);
    if (!node) return;
    node.focus();
    setHighlightedReplyId(focusReplyId);
    setFocusReplyId(null);
  }, [focusReplyId, visibleReplies]);

  useEffect(() => {
    if (!pendingLoadedReplyFocusId) return;
    const node = replyRefs.current.get(pendingLoadedReplyFocusId);
    if (node) node.focus();
    // Clear even when the row never mounts. A leftover id would focus a later
    // reply that reuses it (nothing renderable, or the item was removed).
    setPendingLoadedReplyFocusId(null);
  }, [pendingLoadedReplyFocusId, visibleReplies]);

  useEffect(() => {
    if (!highlightedReplyId) return;
    const timer = window.setTimeout(() => setHighlightedReplyId(null), 1000);
    return () => window.clearTimeout(timer);
  }, [highlightedReplyId]);

  const visibleRepliesRef = useRef(visibleReplies);
  visibleRepliesRef.current = visibleReplies;
  const utilsRef = useRef(utils);
  utilsRef.current = utils;

  useEffect(() => {
    const target = parseHashTarget(location.hash);
    const illegalReply =
      illegalHashTarget(location.hash) && location.hash.toLowerCase().startsWith('#reply-');
    const illegalParent = illegalParentId(location.search);
    const topicIdForHash = topicQuery.data?.id;
    if (illegalParent) {
      if (!topicIdForHash) return;
      const key = `parent:${location.search}${location.hash}`;
      if (hashAttempt.current === key) return;
      hashAttempt.current = key;
      setHashMissing(false);
      setHashInComments(true);
      const title = document.getElementById('forum-replies-title');
      if (title) revealElement(title);
      return;
    }
    if ((!target || target.kind !== 'reply') && !illegalReply) return;
    if (!topicIdForHash) return;
    if (hashAttempt.current === location.hash) return;
    hashAttempt.current = location.hash;
    if (illegalReply) {
      setHashMissing(false);
      setHashInComments(true);
      const title = document.getElementById('forum-replies-title');
      if (title) revealElement(title);
      return;
    }
    if (!target || target.kind !== 'reply') return;
    setHashInComments(false);
    if (visibleRepliesRef.current.some((reply) => reply.id === target.id)) {
      setHashMissing(false);
      setHashRevealId(target.id);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const page = await utilsRef.current.forum.replies.list.fetch({
          topicId: topicIdForHash,
          aroundId: target.id,
          limit: 20,
        });
        if (cancelled) return;
        if (!page.items.some((reply) => reply.id === target.id)) {
          setHashMissing(true);
          const title = document.getElementById('forum-replies-title');
          if (title) revealElement(title);
          return;
        }
        setAnchoredReplies(page.items);
        setHashMissing(false);
        setHashRevealId(target.id);
      } catch {
        if (cancelled) return;
        setHashMissing(true);
        const title = document.getElementById('forum-replies-title');
        if (title) revealElement(title);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [location.hash, location.search, topicQuery.data?.id]);

  useLayoutEffect(() => {
    if (!hashRevealId) return;
    const node = replyRefs.current.get(hashRevealId);
    if (!node) return;
    setHighlightedReplyId(hashRevealId);
    revealElement(node);
    setHashRevealId(null);
  }, [hashRevealId, visibleReplies]);

  const fetchNextRepliesPage = useCallback(
    async (failureId: string) => {
      try {
        const result = await repliesQuery.fetchNextPage();
        if (fetchNextPageFailed(result)) {
          setAutoLoadFailedReplyId(failureId);
          return null;
        }
        return result;
      } catch {
        setAutoLoadFailedReplyId(failureId);
        return null;
      }
    },
    [repliesQuery.fetchNextPage],
  );

  useEffect(() => {
    if (!pendingCreatedReplyId) return;
    if (autoLoadFailedReplyId === pendingCreatedReplyId) return;
    if (repliesQuery.hasNextPage && !repliesQuery.isFetchingNextPage) {
      void (async () => {
        await fetchNextRepliesPage(pendingCreatedReplyId);
      })();
      return;
    }
    const createdReplyIsVisible = visibleReplies.some(
      (reply) => reply.id === pendingCreatedReplyId,
    );
    if (!repliesQuery.hasNextPage && !repliesQuery.isFetchingNextPage && createdReplyIsVisible) {
      setHighlightedReplyId(pendingCreatedReplyId);
      setFocusReplyId(pendingCreatedReplyId);
      replyRefs.current.get(pendingCreatedReplyId)?.scrollIntoView({ block: 'nearest' });
      setPendingCreatedReplyId(null);
    }
  }, [
    pendingCreatedReplyId,
    autoLoadFailedReplyId,
    fetchNextRepliesPage,
    repliesQuery.hasNextPage,
    repliesQuery.isFetchingNextPage,
    visibleReplies,
  ]);

  const isLoadingMoreReplies =
    isRetryingReplies ||
    repliesQuery.isFetchingNextPage ||
    (showLoadedReplyPages && repliesQuery.isLoading);
  const allRepliesShown =
    showLoadedReplyPages && repliesQuery.isSuccess && !repliesQuery.hasNextPage;
  const showLoadMoreError =
    (repliesQuery.isFetchNextPageError || autoLoadFailedReplyId !== null) && !isLoadingMoreReplies;
  const deletingTopic = deleteTopic.isPending && confirmingDelete?.kind === 'topic';

  useEffect(() => {
    if (showLoadMoreError) {
      retryButtonRef.current?.focus();
    }
  }, [showLoadMoreError]);

  useEffect(() => {
    if (!restoreLoadMoreButtonFocus || isLoadingMoreReplies) return;
    const button = loadMoreButtonRef.current;
    if (button && !button.disabled) {
      button.focus();
    }
    setRestoreLoadMoreButtonFocus(false);
  }, [isLoadingMoreReplies, restoreLoadMoreButtonFocus]);

  useEffect(() => {
    const topic = topicQuery.data;
    if (!topic || session.user?.id !== topic.author.id || session.isBanned) {
      setShowEditAction(false);
      return;
    }
    const serverOffsetMs = Date.parse(topic.serverNow) - Date.now();
    const editableUntilMs = Date.parse(topic.editableUntil);
    const update = () => {
      const stillEditable = Date.now() + serverOffsetMs < editableUntilMs;
      setShowEditAction(stillEditable);
      if (!stillEditable && document.activeElement === editLinkRef.current) {
        titleRef.current?.focus();
      }
      return stillEditable;
    };
    if (!update()) return;
    const delay = Math.max(0, editableUntilMs - (Date.now() + serverOffsetMs));
    const timeout = window.setTimeout(update, delay);
    return () => window.clearTimeout(timeout);
  }, [session.isBanned, session.user?.id, topicQuery.data]);

  if (topicQuery.isLoading) {
    return (
      <PageShell>
        <PageMeta title={tt('state.loading')} />
        <div className="space-y-4">
          {/* CH-226 §6-2: no breadcrumbs or reply area while loading; the notice leads. */}
          <ForumSessionNotice ref={sessionNoticeRef} />
          <div className="h-6 w-1/3 animate-pulse motion-reduce:animate-none rounded bg-neutral-200" />
          <div className="h-32 animate-pulse motion-reduce:animate-none rounded-2xl bg-card/60" />
        </div>
      </PageShell>
    );
  }

  if (topicQuery.isError || !topicQuery.data) {
    const isNotFound = topicQuery.error?.data?.code === 'NOT_FOUND';
    return (
      <PageShell>
        <PageMeta title={slug} />
        <div className="space-y-4">
          <Breadcrumbs
            items={[
              { label: tt('breadcrumb.home'), to: '/' },
              { label: tt('forum.list.title'), to: '/forum' },
              { label: slug },
            ]}
          />
          <ForumSessionNotice ref={sessionNoticeRef} />
          <p className="rounded-lg border border-dashed border-neutral-300 p-8 text-center text-neutral-600">
            {isNotFound
              ? tt('state.notFound')
              : appErrorMessage(locale.locale, topicQuery.error?.data?.appCode)}
          </p>
        </div>
      </PageShell>
    );
  }

  const topic = topicQuery.data;
  // CH-253 §2-4: the API sends 'blocked' only to the author; no title or body.
  if (topic.safetyStatus === 'blocked') {
    return (
      <PageShell>
        <BlockedTopicNotice showSessionNotice />
      </PageShell>
    );
  }
  const isOwner = session.user?.id === topic.author.id;
  const canDeleteTopic = isOwner || canModerate;
  const editableUntilTime = new Date(topic.editableUntil).toLocaleTimeString(locale.locale, {
    hour: '2-digit',
    minute: '2-digit',
  });

  const onSubmitReply = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setReplyError(null);
    clearDeleteState();
    const parsed = replyBodySchema.safeParse(replyBody);
    if (!parsed.success) {
      setReplyError(
        parsed.error.issues[0]
          ? fieldErrorMessage(locale.locale, parsed.error.issues[0].message)
          : tt('state.error'),
      );
      return;
    }
    const userId = session.user?.id;
    // §7-4a: written before the request, so a rejected session cannot lose it.
    if (userId) {
      saveReplyDraft({
        target: { kind: 'reply', topicId: topic.id },
        userId,
        draft: { body: replyBody },
      });
    }
    createReply.mutate({ topicId: topic.id, body: parsed.data });
  };

  const onLoadMoreReplies = async () => {
    const beforeIds = new Set(visibleReplies.map((reply) => reply.id));
    clearDeleteState();
    setShowLoadedReplyPages(true);
    setAutoLoadFailedReplyId(null);
    const result = await fetchNextRepliesPage('manual');
    if (!result) return;
    const pages = result.data?.pages ?? [];
    const mergedLoadedReplies = mergeReplies(pages.flatMap((page) => page.items));
    const newReplies = mergedLoadedReplies.filter((reply) => !beforeIds.has(reply.id));
    if (newReplies.length > 0) {
      setReplyStatus({
        message: tt('forum.detail.repliesLoaded', { count: newReplies.length }),
        visible: false,
      });
    }
    const hasNextPageAfterFetch = Boolean(pages.at(-1)?.nextCursor);
    if (newReplies[0]) {
      if (hasNextPageAfterFetch) {
        // The button is still disabled while this fetch's loading flag is
        // true, so focusing it drops focus to <body>. The new row is
        // focusable (tabIndex=-1) once it commits.
        // Must be set only after this page is in the query cache, or focus cannot find that reply's ref.
        setPendingLoadedReplyFocusId(newReplies[0].id);
      } else {
        setFocusReplyId(newReplies[0].id);
      }
    } else if (hasNextPageAfterFetch) {
      setRestoreLoadMoreButtonFocus(true);
    }
  };

  return (
    <PageShell>
      <PageMeta title={topic.title} />
      <div className="space-y-6">
        <Breadcrumbs
          items={[
            { label: tt('breadcrumb.home'), to: '/' },
            { label: tt('forum.list.title'), to: '/forum' },
            { label: topic.title },
          ]}
        />

        <Card
          className="border-card/60 bg-card/80 backdrop-blur"
          aria-busy={deletingTopic || undefined}
        >
          <CardHeader className="space-y-2">
            <ReportButton targetType="TOPIC" targetId={topic.id}>
              {({ trigger, form }) => (
                <>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      {topic.pinned ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-xs font-medium text-link-strong">
                          <Pin className="size-3" aria-hidden />
                          {tt('forum.badge.pinned')}
                        </span>
                      ) : null}
                      {/* CH-221: the page's only h1. Classes are CardTitle's merged output so
                          it looks the same; CardTitle itself stays h3 for other pages. */}
                      <h1
                        id="forum-topic-title"
                        ref={titleRef}
                        tabIndex={-1}
                        className="font-semibold tracking-tight min-w-0 wrap-anywhere text-2xl"
                      >
                        {topic.title}
                      </h1>
                      {topic.safetyStatus === 'review' ? <ReviewTag /> : null}
                    </div>
                    {confirmingDelete?.kind !== 'topic' || !canDeleteTopic ? (
                      <div className="flex items-center gap-2">
                        {!isOwner ? trigger : null}
                        {showEditAction ? (
                          <Link
                            ref={editLinkRef}
                            to="edit"
                            aria-label={tt('forum.detail.editAria')}
                            onClick={clearTopicFeedback}
                            className="rounded-md border border-neutral-200 px-2 py-1 text-xs text-neutral-700 hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                          >
                            {tt('forum.detail.edit')}
                          </Link>
                        ) : null}
                        {canModerate ? (
                          <button
                            ref={pinButtonRef}
                            data-moderation-focus="forum-topic-title"
                            type="button"
                            onClick={() => {
                              clearTopicFeedback();
                              setPinned.mutate({ id: topic.id, pinned: !topic.pinned });
                            }}
                            disabled={setPinned.isPending}
                            className="rounded-md border border-neutral-200 px-2 py-1 text-xs text-neutral-700 hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-50"
                          >
                            {setPinned.isPending
                              ? topic.pinned
                                ? tt('forum.detail.unpinning')
                                : tt('forum.detail.pinning')
                              : topic.pinned
                                ? tt('forum.detail.unpin')
                                : tt('forum.detail.pin')}
                          </button>
                        ) : null}
                        {canDeleteTopic ? (
                          <button
                            ref={topicDeleteButtonRef}
                            data-moderation-focus="forum-topic-title"
                            type="button"
                            onClick={() => {
                              clearTopicFeedback();
                              setConfirmingDelete({ kind: 'topic' });
                            }}
                            disabled={deleteTopic.isPending}
                            aria-label={tt('forum.detail.deleteTopicAria')}
                            className="rounded-md border border-danger-border px-2 py-1 text-xs text-danger hover:bg-danger-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-50"
                          >
                            {tt('forum.detail.delete')}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  {form}
                </>
              )}
            </ReportButton>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
              <span className="font-medium text-neutral-700">@{topic.author.username}</span>
              <time dateTime={topic.createdAt} className="whitespace-nowrap">
                {new Date(topic.createdAt).toLocaleString(locale.locale)}
              </time>
              {topic.editedAt ? (
                <span className="text-neutral-600">
                  · {tt('forum.detail.edited')}
                  <time dateTime={topic.editedAt} className="sr-only">
                    {new Date(topic.editedAt).toLocaleString(locale.locale)}
                  </time>
                </span>
              ) : null}
              {showEditAction ? (
                <span className="text-neutral-600">
                  · {tt('forum.detail.editableUntil', { time: editableUntilTime })}
                </span>
              ) : null}
            </div>
            <p
              ref={topicNoticeRef}
              role="status"
              tabIndex={-1}
              className={
                topicNotice
                  ? 'mt-2 rounded-md border border-success-border bg-success-soft px-3 py-2 text-sm text-success focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500'
                  : 'sr-only'
              }
            >
              {topicNotice}
            </p>
            {topicError ? (
              <p
                role="alert"
                className="mt-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
              >
                {topicError}
              </p>
            ) : null}
            {confirmingDelete?.kind === 'topic' && canDeleteTopic ? (
              <DeleteConfirmGroup
                focusFallbackId="forum-topic-title"
                label={tt('forum.detail.confirmDelete')}
                dangerLabel={
                  deletingTopic ? tt('forum.detail.deleting') : tt('forum.detail.delete')
                }
                cancelLabel={tt('forum.detail.deleteCancel')}
                disabled={deletingTopic}
                showReason={canModerate && session.user?.id !== topic.author.id}
                cancelRef={cancelDeleteButtonRef}
                onConfirm={(reason) =>
                  deleteTopic.mutate(reason ? { id: topic.id, reason } : { id: topic.id })
                }
                onCancel={() => {
                  setConfirmingDelete(null);
                  focusDeleteButton({ kind: 'topic' });
                }}
              />
            ) : null}
            {deleteError?.kind === 'topic' ? (
              <p
                role="alert"
                className="mt-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
              >
                {deleteError.message}
              </p>
            ) : null}
          </CardHeader>
          <CardContent>
            <MarkdownView body={topic.body} />
          </CardContent>
        </Card>

        <section className="space-y-4">
          <h2
            id="forum-replies-title"
            tabIndex={-1}
            className="scroll-mt-20 text-xl font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            {tt('forum.detail.repliesTitle', { count: topic.replyCount })}
          </h2>
          <HashTargetNotice
            message={
              hashMissing
                ? tt('notifications.targetMissing')
                : hashInComments
                  ? tt('notifications.targetInComments')
                  : ''
            }
            actionHref={hashMissing ? '#forum-replies-title' : undefined}
            actionLabel={hashMissing ? tt('notifications.targetMissingActionForum') : undefined}
          />
          <p
            ref={replyStatusRef}
            role="status"
            tabIndex={-1}
            className={
              replyStatus.visible
                ? 'rounded-md border border-success-border bg-success-soft px-3 py-2 text-sm text-success focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500'
                : 'sr-only'
            }
          >
            {replyStatus.message}
          </p>

          {visibleReplies.length === 0 ? (
            <p className="rounded-md border border-dashed border-neutral-200 bg-card/60 p-4 text-center text-sm text-muted">
              {tt('forum.detail.noReplies')}
            </p>
          ) : (
            <ul className="space-y-3">
              {visibleReplies.map((reply, replyIndex) => {
                const canDelete = session.user?.id === reply.author.id || canModerate;
                const confirmingThisReply =
                  confirmingDelete?.kind === 'reply' && confirmingDelete.id === reply.id;
                return (
                  <ForumReplyItem
                    key={reply.id}
                    reply={reply}
                    locale={locale.locale}
                    tableRegionPrefix={tt('a11y.scrollTableReplyPrefix', { n: replyIndex + 1 })}
                    highlighted={highlightedReplyId === reply.id}
                    canDelete={canDelete}
                    showReport={session.user?.id !== reply.author.id}
                    confirming={confirmingThisReply && canDelete}
                    deleting={Boolean(deleteReply.isPending) && confirmingThisReply}
                    showReason={canModerate && session.user?.id !== reply.author.id}
                    errorMessage={
                      deleteError?.kind === 'reply' && deleteError.id === reply.id
                        ? deleteError.message
                        : null
                    }
                    deleteAriaLabel={tt('forum.detail.deleteReplyAria', {
                      user: reply.author.username,
                    })}
                    deleteLabel={tt('forum.detail.delete')}
                    confirmLabel={tt('forum.detail.confirmDeleteReply')}
                    deletingLabel={tt('forum.detail.deleting')}
                    cancelLabel={tt('forum.detail.deleteCancel')}
                    listRef={replyRefs}
                    deleteButtonRef={replyDeleteButtonRefs}
                    cancelRef={cancelDeleteButtonRef}
                    onAskDelete={askDeleteReply}
                    onConfirmDelete={confirmDeleteReply}
                    onCancelDelete={cancelDeleteReply}
                  />
                );
              })}
            </ul>
          )}

          {replyNextCursor ? (
            showLoadMoreError ? (
              <div
                role="alert"
                className="flex items-center justify-center gap-3 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
              >
                <span>{tt('forum.detail.loadMoreFailed')}</span>
                <button
                  ref={retryButtonRef}
                  type="button"
                  disabled={isRetryingReplies}
                  aria-busy={isRetryingReplies}
                  onClick={() => {
                    void (async () => {
                      setIsRetryingReplies(true);
                      if (pendingCreatedReplyId) {
                        const result = await fetchNextRepliesPage(pendingCreatedReplyId);
                        if (result) {
                          setAutoLoadFailedReplyId(null);
                        }
                      } else {
                        await onLoadMoreReplies();
                      }
                      setIsRetryingReplies(false);
                    })();
                  }}
                  className="min-h-9 rounded-md border border-danger-border-strong bg-card px-3 py-1 text-xs font-medium text-danger hover:bg-danger-soft-strong disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0"
                >
                  {isRetryingReplies ? tt('state.loading') : tt('state.retry')}
                </button>
              </div>
            ) : allRepliesShown ? (
              <p className="text-center text-xs text-neutral-600">
                {tt('forum.detail.allRepliesShown')}
              </p>
            ) : (
              <div className="flex justify-center">
                <Button
                  ref={loadMoreButtonRef}
                  type="button"
                  variant="outline"
                  className="w-full sm:w-auto"
                  onClick={() => void onLoadMoreReplies()}
                  disabled={isLoadingMoreReplies}
                  aria-busy={isLoadingMoreReplies}
                >
                  {isLoadingMoreReplies ? tt('state.loading') : tt('forum.detail.loadMoreReplies')}
                </Button>
              </div>
            )
          ) : null}

          {/* CH-226 §6-2: stays mounted; when shown it takes the sign-in prompt's place. */}
          <ForumSessionNotice ref={sessionNoticeRef} />
          {session.isAuthenticated && session.isBanned ? (
            <BannedNotice>{tt('ban.cannotReply')}</BannedNotice>
          ) : session.isAuthenticated ? (
            <form
              ref={replyFormRef}
              onSubmit={onSubmitReply}
              className="space-y-2 rounded-2xl border border-card/60 bg-card/80 p-4 backdrop-blur"
            >
              <label htmlFor="reply-body" className="block text-sm font-medium text-neutral-700">
                {tt('forum.detail.replyLabel')}
              </label>
              <textarea
                ref={replyBodyRef}
                id="reply-body"
                value={replyBody}
                aria-describedby={describedBy(replyRestored?.text ? restoredLineId : undefined)}
                onChange={(e) => {
                  setReplyBody(e.target.value);
                  setReplyRestored(null);
                  clearDeleteState();
                }}
                placeholder={tt('forum.detail.replyPlaceholder')}
                rows={4}
                maxLength={5000}
                className="w-full scroll-mt-20 resize-y rounded-md border border-input hover:border-input-hover bg-card px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-card aria-invalid:border-danger-line"
              />
              {replyError ? (
                <p
                  role="alert"
                  className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
                >
                  {replyError}
                </p>
              ) : null}
              <p
                id={restoredLineId}
                role="status"
                className={replyRestored?.text ? 'text-sm text-neutral-600' : 'sr-only'}
              >
                {replyRestored?.text ?? ''}
              </p>
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-muted">{tt('forum.detail.markdownNote')}</span>
                <Button type="submit" disabled={createReply.isPending || !replyBody.trim()}>
                  {createReply.isPending
                    ? tt('forum.detail.replySubmitting')
                    : tt('forum.detail.replySubmit')}
                </Button>
              </div>
              <p className="text-xs text-neutral-600">{tt('comments.mentionHint')}</p>
            </form>
          ) : sessionNoticeShown ? null : (
            <p className="rounded-2xl border border-dashed border-neutral-300 bg-card/60 p-4 text-center text-sm text-neutral-600 backdrop-blur">
              <Link
                to="/login"
                state={{ from: `/forum/${slug}` }}
                className="font-medium text-link hover:underline"
              >
                {tt('forum.detail.loginToReply')}
              </Link>
            </p>
          )}
        </section>
      </div>
    </PageShell>
  );
});

const ForumReplyItem = memo(function ForumReplyItem({
  reply,
  locale,
  tableRegionPrefix,
  highlighted,
  canDelete,
  showReport,
  confirming,
  deleting,
  showReason,
  errorMessage,
  deleteAriaLabel,
  deleteLabel,
  confirmLabel,
  deletingLabel,
  cancelLabel,
  listRef,
  deleteButtonRef,
  cancelRef,
  onAskDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  reply: TopicReply;
  locale: string;
  /** CH-220 §2-5: prepended to every table region label in this reply. */
  tableRegionPrefix: string;
  highlighted: boolean;
  canDelete: boolean;
  showReport: boolean;
  confirming: boolean;
  deleting: boolean;
  showReason: boolean;
  errorMessage: string | null;
  deleteAriaLabel: string;
  deleteLabel: string;
  confirmLabel: string;
  deletingLabel: string;
  cancelLabel: string;
  listRef: RefObject<Map<string, HTMLLIElement>>;
  deleteButtonRef: RefObject<Map<string, HTMLButtonElement>>;
  cancelRef: RefObject<HTMLButtonElement | null>;
  onAskDelete: (replyId: string) => void;
  onConfirmDelete: (replyId: string, reason?: string) => void;
  onCancelDelete: (replyId: string) => void;
}) {
  return (
    <li
      ref={(node) => {
        if (node) {
          listRef.current.set(reply.id, node);
        } else {
          listRef.current.delete(reply.id);
        }
      }}
      id={`reply-${reply.id}`}
      tabIndex={-1}
      aria-busy={deleting || undefined}
      className={`scroll-mt-20 rounded-2xl border p-4 backdrop-blur transition-colors ease-out focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 motion-reduce:transition-none ${
        highlighted
          ? 'border-accent-border bg-accent-soft duration-0'
          : 'border-card/60 bg-card/80 duration-1000'
      }`}
    >
      <ReportButton targetType="REPLY" targetId={reply.id}>
        {({ trigger, form }) => (
          <>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-neutral-600">
              <span className="min-w-0 truncate font-medium text-neutral-700">
                @{reply.author.username}
              </span>
              <div className="ml-auto flex shrink-0 items-center gap-3">
                <time dateTime={reply.createdAt} className="whitespace-nowrap">
                  {new Date(reply.createdAt).toLocaleString(locale)}
                </time>
                {showReport ? trigger : null}
                {canDelete && !confirming ? (
                  <button
                    ref={(node) => {
                      if (node) {
                        deleteButtonRef.current.set(reply.id, node);
                      } else {
                        deleteButtonRef.current.delete(reply.id);
                      }
                    }}
                    type="button"
                    onClick={() => onAskDelete(reply.id)}
                    aria-label={deleteAriaLabel}
                    data-moderation-focus={`reply-${reply.id}`}
                    className="inline-flex min-h-6 items-center rounded px-1 text-danger hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:no-underline"
                  >
                    {deleteLabel}
                  </button>
                ) : null}
              </div>
            </div>
            {form}
          </>
        )}
      </ReportButton>
      <div className="mt-2 min-w-0">
        <MarkdownView body={reply.body} tableRegionPrefix={tableRegionPrefix} />
      </div>
      {confirming ? (
        <DeleteConfirmGroup
          focusFallbackId={`reply-${reply.id}`}
          label={confirmLabel}
          dangerLabel={deleting ? deletingLabel : deleteLabel}
          cancelLabel={cancelLabel}
          disabled={deleting}
          showReason={showReason}
          cancelRef={cancelRef}
          onConfirm={(reason) => onConfirmDelete(reply.id, reason)}
          onCancel={() => onCancelDelete(reply.id)}
        />
      ) : null}
      {errorMessage ? (
        <p
          role="alert"
          className="mt-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
        >
          {errorMessage}
        </p>
      ) : null}
    </li>
  );
});

function DeleteConfirmGroup({
  label,
  dangerLabel,
  cancelLabel,
  disabled,
  showReason = false,
  focusFallbackId,
  cancelRef,
  onConfirm,
  onCancel,
}: {
  label: string;
  dangerLabel: string;
  cancelLabel: string;
  disabled: boolean;
  showReason?: boolean;
  /** CH-261 7-3: element that receives focus if this group disappears. */
  focusFallbackId?: string;
  cancelRef: RefObject<HTMLButtonElement | null>;
  onConfirm: (reason?: string) => void;
  onCancel: () => void;
}) {
  const { locale } = useStores();
  const promptId = useId();
  const [reason, setReason] = useState('');
  return (
    <div
      role="group"
      aria-label={label}
      data-moderation-focus={focusFallbackId}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          if (!disabled) {
            onCancel();
          }
        }
      }}
      className={
        showReason
          ? 'mt-2 flex flex-col gap-2 rounded-md border border-danger-border bg-danger-soft px-3 py-1.5 text-xs'
          : 'mt-2 flex flex-wrap items-center justify-end gap-x-3 gap-y-1 rounded-md border border-danger-border bg-danger-soft px-3 py-1.5 text-xs'
      }
    >
      <span id={promptId} className={showReason ? 'text-danger' : 'mr-auto text-danger'}>
        {label}
      </span>
      {showReason ? (
        <DeleteReasonField
          locale={locale.locale}
          value={reason}
          readOnly={disabled}
          onChange={setReason}
        />
      ) : null}
      <div className={showReason ? 'flex justify-end gap-3' : 'contents'}>
        <button
          type="button"
          aria-describedby={promptId}
          disabled={disabled}
          onClick={() => {
            const trimmed = reason.trim();
            onConfirm(showReason && trimmed ? trimmed : undefined);
          }}
          className="inline-flex min-h-6 items-center rounded px-1 font-semibold text-danger hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-not-allowed disabled:no-underline disabled:opacity-50"
        >
          {dangerLabel}
        </button>
        <button
          ref={cancelRef}
          type="button"
          disabled={disabled}
          onClick={onCancel}
          className="inline-flex min-h-6 items-center rounded px-1 text-neutral-600 hover:text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {cancelLabel}
        </button>
      </div>
    </div>
  );
}
