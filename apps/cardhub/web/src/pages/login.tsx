import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { observer } from 'mobx-react-lite';
import { Button, Card, CardContent, CardHeader } from '@repo/ui-web';
import { APP_ERROR_CODES, appErrorMessage, fieldErrorMessage, loginInput, t } from '@repo/shared';
import { PageShell } from '../components/page-shell';
import { Breadcrumbs } from '../components/breadcrumbs';
import { PageMeta } from '../components/page-meta';
import { resolvePostAuthRedirect } from '../lib/auth-redirect';
import { useStores } from '../stores/root-store';
import { trpc } from '../lib/trpc';

export const LoginPage = observer(function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { locale, session } = useStores();
  const tt = (key: string) => t(locale.locale, key);

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const incoming = location.state as { from?: unknown; notice?: string } | null;
  const incomingNotice = incoming?.notice;
  const [notice] = useState(
    incomingNotice === 'signedOutAll' ||
      incomingNotice === 'sessionExpired' ||
      incomingNotice === 'passwordReset'
      ? incomingNotice
      : null,
  );
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const clearedNotice = useRef(false);
  const noticeText =
    notice === 'signedOutAll'
      ? tt('auth.notice.signedOutAll')
      : notice === 'sessionExpired'
        ? tt('auth.notice.sessionExpired')
        : notice === 'passwordReset'
          ? tt('auth.notice.passwordReset')
          : null;

  useEffect(() => {
    if (!notice || clearedNotice.current) return;
    clearedNotice.current = true;
    noticeRef.current?.focus();
    navigate('.', { replace: true, state: { from: incoming?.from } });
  }, [incoming?.from, navigate, notice]);

  // Pages that redirect anonymous visitors should call navigate('/login',
  // { state: { from: location } }) so we can restore them post-login.
  const redirectTo = resolvePostAuthRedirect(location.state);

  const utils = trpc.useUtils();
  const mutation = trpc.auth.login.useMutation({
    onSuccess(data) {
      session.signIn(data.token, data.user);
      void utils.listings.invalidate();
      navigate(redirectTo, { replace: true });
    },
    onError(err) {
      if (err.data?.appCode === APP_ERROR_CODES.INVALID_CREDENTIALS) {
        setError(tt('auth.login.unauthorized'));
        return;
      }
      setError(appErrorMessage(locale.locale, err.data?.appCode));
    },
  });

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    const parsed = loginInput.safeParse({ identifier, password });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setError(
        issue ? fieldErrorMessage(locale.locale, issue.message) : tt('auth.errors.required'),
      );
      return;
    }
    mutation.mutate(parsed.data);
  };

  return (
    <PageShell>
      <PageMeta title={tt('auth.login.title')} />
      <div className="mx-auto max-w-md space-y-6">
        <Breadcrumbs
          items={[{ label: tt('breadcrumb.home'), to: '/' }, { label: tt('auth.login.title') }]}
        />

        <Card className="border-card/60 bg-card/80 backdrop-blur">
          <CardHeader>
            <h1 className="font-semibold tracking-tight text-2xl">{tt('auth.login.title')}</h1>
            <p className="text-sm text-neutral-600">{tt('auth.login.subtitle')}</p>
          </CardHeader>
          <CardContent>
            {noticeText ? (
              <p
                ref={noticeRef}
                role="status"
                tabIndex={-1}
                className={
                  notice === 'signedOutAll' || notice === 'passwordReset'
                    ? 'mb-4 rounded-md border border-success-border bg-success-soft px-3 py-2 text-sm text-success focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500'
                    : 'mb-4 rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm text-neutral-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500'
                }
              >
                {noticeText}
              </p>
            ) : null}
            <form onSubmit={onSubmit} className="space-y-4">
              <label className="block space-y-1 text-sm">
                <span className="text-xs font-medium uppercase tracking-widest text-muted">
                  {tt('auth.fields.identifier')}
                </span>
                <input
                  type="text"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  autoComplete="username"
                  required
                  className="w-full rounded-md border border-input hover:border-input-hover bg-card px-3 py-2 text-base text-neutral-900 shadow-sm transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-card aria-invalid:border-danger-line"
                />
              </label>
              <label className="block space-y-1 text-sm">
                <span className="text-xs font-medium uppercase tracking-widest text-muted">
                  {tt('auth.fields.password')}
                </span>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                  minLength={8}
                  className="w-full rounded-md border border-input hover:border-input-hover bg-card px-3 py-2 text-base text-neutral-900 shadow-sm transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-card aria-invalid:border-danger-line"
                />
              </label>

              {error ? (
                <p
                  role="alert"
                  className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
                >
                  {error}
                </p>
              ) : null}

              <Button type="submit" className="w-full" disabled={mutation.isPending}>
                {mutation.isPending ? tt('auth.actions.submitting') : tt('auth.actions.login')}
              </Button>

              <p className="text-center text-xs text-muted">
                <Link
                  to="/forgot-password"
                  className="inline-flex min-h-6 items-center rounded-sm text-link hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                >
                  {tt('auth.forgot.link')}
                </Link>
              </p>
              <p className="text-center text-xs text-muted">
                <Link
                  to="/register"
                  state={{ from: redirectTo }}
                  className="text-link hover:underline"
                >
                  {tt('auth.actions.toRegister')}
                </Link>
              </p>
            </form>
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
});
