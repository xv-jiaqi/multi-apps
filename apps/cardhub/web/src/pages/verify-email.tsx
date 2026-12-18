import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { observer } from 'mobx-react-lite';
import { Button, Card, CardContent, CardHeader } from '@repo/ui-web';
import { APP_ERROR_CODES, t } from '@repo/shared';
import { PageShell } from '../components/page-shell';
import { Breadcrumbs } from '../components/breadcrumbs';
import { PageMeta } from '../components/page-meta';
import { ErrorBox, dataErrorRetryClassName } from '../components/error-box';
import { useStores } from '../stores/root-store';
import { trpc } from '../lib/trpc';
import { readTrpcErrorField, useNoReferrer } from '../lib/email-links';

type VerifyView =
  | { kind: 'checking' }
  | { kind: 'success' }
  | { kind: 'invalid' }
  | { kind: 'failed'; messageKey: 'auth.verify.failed' | 'error.app.TOO_MANY_REQUESTS' };

type VerifyOutcome = Exclude<VerifyView, { kind: 'checking' }>;

/**
 * StrictMode mounts, unmounts and mounts again, which resets refs. Share the
 * in-flight call per token at module level so `auth.verifyEmail` runs once (2-1).
 */
const inflight = new Map<string, Promise<VerifyOutcome>>();

function classify(error: unknown): VerifyOutcome {
  const appCode = readTrpcErrorField(error, 'appCode');
  if (appCode === APP_ERROR_CODES.EMAIL_TOKEN_INVALID) return { kind: 'invalid' };
  if (
    appCode === APP_ERROR_CODES.TOO_MANY_REQUESTS ||
    readTrpcErrorField(error, 'code') === 'TOO_MANY_REQUESTS'
  ) {
    return { kind: 'failed', messageKey: 'error.app.TOO_MANY_REQUESTS' };
  }
  return { kind: 'failed', messageKey: 'auth.verify.failed' };
}

export const VerifyEmailPage = observer(function VerifyEmailPage() {
  const { locale, session } = useStores();
  const tt = (key: string) => t(locale.locale, key);
  const [params] = useSearchParams();
  const token = params.get('token');
  const verifiedFlag = params.get('verified') === '1';
  const tokenRef = useRef(token);
  useNoReferrer();

  const [view, setView] = useState<VerifyView>(() => {
    if (token) return { kind: 'checking' };
    return verifiedFlag ? { kind: 'success' } : { kind: 'invalid' };
  });
  const [attempt, setAttempt] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const utils = trpc.useUtils();
  const verify = utils.client.auth.verifyEmail.mutate;

  const settle = useCallback((outcome: VerifyOutcome) => {
    // 2-7: drop the token from the address bar and history once there is a result.
    window.history.replaceState(
      window.history.state,
      '',
      outcome.kind === 'success' ? '/verify-email?verified=1' : '/verify-email',
    );
    setView(outcome);
  }, []);

  useEffect(() => {
    const current = tokenRef.current;
    if (!current) return;
    let active = true;
    let call = inflight.get(current);
    if (!call || attempt > 0) {
      call = verify({ token: current }).then(
        (): VerifyOutcome => ({ kind: 'success' }),
        (error: unknown): VerifyOutcome => classify(error),
      );
      inflight.set(current, call);
    }
    void call.then((outcome) => {
      if (active) settle(outcome);
    });
    return () => {
      active = false;
    };
    // `attempt` re-runs the effect for a retry.
  }, [attempt, settle, verify]);

  const retry = () => {
    if (!tokenRef.current) return;
    setView({ kind: 'checking' });
    setAttempt((n) => n + 1);
  };

  useEffect(() => {
    if (view.kind === 'success' || view.kind === 'invalid') headingRef.current?.focus();
    if (view.kind === 'failed') retryRef.current?.focus();
  }, [view.kind]);

  const signedIn = session.isAuthenticated;
  const titleKey =
    view.kind === 'success'
      ? 'auth.verify.successTitle'
      : view.kind === 'invalid'
        ? 'auth.verify.invalidTitle'
        : 'auth.verify.title';

  return (
    <PageShell>
      <PageMeta title={tt(titleKey)} noindex />
      <div className="mx-auto max-w-md space-y-6">
        <Breadcrumbs
          items={[{ label: tt('breadcrumb.home'), to: '/' }, { label: tt('auth.verify.title') }]}
        />
        <Card className="border-card/60 bg-card/80 backdrop-blur">
          <CardHeader>
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="scroll-mt-20 font-semibold tracking-tight text-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              {tt(titleKey)}
            </h1>
          </CardHeader>
          <CardContent className="space-y-4">
            {view.kind === 'checking' ? (
              <p
                role="status"
                className="rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm text-neutral-700"
              >
                {tt('auth.verify.checking')}
              </p>
            ) : null}

            {view.kind === 'success' ? (
              <>
                <p
                  role="status"
                  className="rounded-md border border-success-border bg-success-soft px-3 py-2 text-sm text-success"
                >
                  {tt('auth.verify.successBody')}
                </p>
                <Button asChild className="w-full">
                  <Link to={signedIn ? '/me' : '/login'}>
                    {signedIn ? tt('auth.verify.toMe') : tt('auth.actions.login')}
                  </Link>
                </Button>
              </>
            ) : null}

            {view.kind === 'invalid' ? (
              <>
                <p className="text-sm text-neutral-700 wrap-anywhere">
                  {tt('error.app.EMAIL_TOKEN_INVALID')}
                </p>
                {signedIn ? null : (
                  <p className="text-sm text-neutral-600 wrap-anywhere">
                    {tt('auth.verify.invalidHint')}
                  </p>
                )}
                <Button asChild className="w-full">
                  <Link to={signedIn ? '/me' : '/login'}>
                    {signedIn ? tt('auth.verify.toMe') : tt('auth.actions.login')}
                  </Link>
                </Button>
              </>
            ) : null}

            {view.kind === 'failed' ? (
              <ErrorBox
                title={tt(view.messageKey)}
                retry={retry}
                retryLabel={tt('state.retry')}
                retryingLabel={tt('state.retrying')}
                retryClassName={`${dataErrorRetryClassName} scroll-mt-20`}
                retryRef={retryRef}
              />
            ) : null}
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
});
