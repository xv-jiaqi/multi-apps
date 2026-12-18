import { useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { Button } from '@repo/ui-web';
import { APP_ERROR_CODES, t } from '@repo/shared';
import { useStores } from '../stores/root-store';
import { trpc } from '../lib/trpc';
import { useAppMutationError } from '../lib/app-mutation-error';
import { readTrpcErrorField } from '../lib/email-links';

const RESEND_COOLDOWN_MS = 60_000;

type Notice = { id: number; text: string };

type EmailNoticeState = { kind: 'idle' } | { kind: 'sent' } | { kind: 'alreadyVerified' };

/**
 * CH-310 §5: shown under the email line on /me while `users.me.emailVerifiedAt`
 * is null. Hidden when verified, when the field is missing, and while /me is
 * loading or failed (the caller only renders it for loaded data).
 */
export const MeEmailVerification = observer(function MeEmailVerification({
  emailVerifiedAt,
}: {
  emailVerifiedAt: string | null | undefined;
}) {
  const { locale } = useStores();
  const tt = (key: string) => t(locale.locale, key);
  const utils = trpc.useUtils();
  const handleMutationError = useAppMutationError();
  const [state, setState] = useState<EmailNoticeState>({ kind: 'idle' });
  const [alert, setAlert] = useState<Notice | null>(null);
  const [cooldown, setCooldown] = useState(false);
  const noticeSeq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const startCooldown = () => {
    setCooldown(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCooldown(false), RESEND_COOLDOWN_MS);
  };

  const nextAlert = (text: string) => {
    noticeSeq.current += 1;
    setAlert({ id: noticeSeq.current, text });
  };

  const mutation = trpc.auth.requestEmailVerification.useMutation({
    onSuccess() {
      setAlert(null);
      setState({ kind: 'sent' });
      startCooldown();
    },
    onError(error) {
      const appCode = readTrpcErrorField(error, 'appCode');
      const code = readTrpcErrorField(error, 'code');
      if (appCode === APP_ERROR_CODES.UNAUTHORIZED || code === 'UNAUTHORIZED') {
        handleMutationError(error);
        return;
      }
      if (appCode === APP_ERROR_CODES.ALREADY_VERIFIED) {
        setAlert(null);
        setState({ kind: 'alreadyVerified' });
        void utils.users.me.invalidate();
        return;
      }
      if (appCode === APP_ERROR_CODES.TOO_MANY_REQUESTS || code === 'TOO_MANY_REQUESTS') {
        nextAlert(tt('me.email.rateLimited'));
        startCooldown();
        return;
      }
      if (appCode === APP_ERROR_CODES.MAIL_NOT_CONFIGURED) {
        nextAlert(tt('error.app.MAIL_NOT_CONFIGURED'));
        return;
      }
      nextAlert(tt('me.email.failed'));
    },
  });
  const sending = mutation.isPending;

  if (emailVerifiedAt !== null) return null;

  const send = () => {
    if (sending || cooldown) return;
    setAlert(null);
    mutation.mutate();
  };

  const sent = state.kind === 'sent';
  const buttonLabel = sending
    ? tt('me.email.sending')
    : sent
      ? tt('me.email.resend')
      : tt('me.email.send');

  return (
    <div className="mt-2 space-y-2">
      <div
        role={sent || state.kind === 'alreadyVerified' ? 'status' : undefined}
        className="flex flex-col gap-2 rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-sm text-warning sm:flex-row sm:items-center sm:justify-between"
      >
        <p className="wrap-anywhere">
          {state.kind === 'alreadyVerified'
            ? tt('error.app.ALREADY_VERIFIED')
            : sent
              ? tt('me.email.sent')
              : tt('me.email.unverified')}
        </p>
        {state.kind === 'alreadyVerified' ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-full scroll-mt-20 sm:w-auto aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            disabled={sending}
            aria-disabled={cooldown || undefined}
            aria-busy={sending || undefined}
            onClick={send}
          >
            {buttonLabel}
          </Button>
        )}
      </div>
      {alert ? (
        <p
          key={alert.id}
          role="alert"
          className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger wrap-anywhere"
        >
          {alert.text}
        </p>
      ) : null}
    </div>
  );
});
