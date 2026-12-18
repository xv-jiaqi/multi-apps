import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { observer } from 'mobx-react-lite';
import { Button, Card, CardContent, CardHeader, Input } from '@repo/ui-web';
import { APP_ERROR_CODES, requestPasswordResetInput, t } from '@repo/shared';
import { PageShell } from '../components/page-shell';
import { Breadcrumbs } from '../components/breadcrumbs';
import { PageMeta } from '../components/page-meta';
import { useStores } from '../stores/root-store';
import { trpc } from '../lib/trpc';
import { readTrpcErrorField } from '../lib/email-links';

type Notice = { id: number; text: string };

const errorBoxClassName =
  'rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger';

export const ForgotPasswordPage = observer(function ForgotPasswordPage() {
  const { locale } = useStores();
  const tt = (key: string) => t(locale.locale, key);
  const emailId = useId();
  const errorId = `${emailId}-error`;
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState<Notice | null>(null);
  const [formError, setFormError] = useState<Notice | null>(null);
  const [sent, setSent] = useState(false);
  const noticeSeq = useRef(0);
  const emailRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const sentRef = useRef<HTMLParagraphElement>(null);
  const focusEmail = useRef(false);
  const focusSubmit = useRef(false);

  const nextNotice = (text: string): Notice => {
    noticeSeq.current += 1;
    return { id: noticeSeq.current, text };
  };

  const mutation = trpc.auth.requestPasswordReset.useMutation({
    onSuccess() {
      setSent(true);
    },
    onError(error) {
      const appCode = readTrpcErrorField(error, 'appCode');
      // 3-5: a rate limit looks exactly like success, so it reveals nothing.
      if (
        appCode === APP_ERROR_CODES.TOO_MANY_REQUESTS ||
        readTrpcErrorField(error, 'code') === 'TOO_MANY_REQUESTS'
      ) {
        setSent(true);
        return;
      }
      if (appCode === APP_ERROR_CODES.MAIL_NOT_CONFIGURED) {
        setFormError(nextNotice(tt('error.app.MAIL_NOT_CONFIGURED')));
      } else {
        setFormError(nextNotice(tt('auth.forgot.failed')));
      }
      focusSubmit.current = true;
    },
  });
  const busy = mutation.isPending;

  useEffect(() => {
    if (sent) sentRef.current?.focus();
  }, [sent]);

  useEffect(() => {
    if (focusEmail.current && fieldError) {
      focusEmail.current = false;
      emailRef.current?.focus();
    }
  }, [fieldError]);

  useEffect(() => {
    if (focusSubmit.current && !busy) {
      focusSubmit.current = false;
      submitRef.current?.focus();
    }
  }, [formError, busy]);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setFormError(null);
    if (!email.trim()) {
      setFieldError(nextNotice(tt('auth.errors.required')));
      focusEmail.current = true;
      return;
    }
    const parsed = requestPasswordResetInput.safeParse({ email });
    if (!parsed.success) {
      const code = parsed.error.issues[0]?.code;
      setFieldError(
        nextNotice(
          code === 'too_big' ? tt('auth.errors.email.tooLong') : tt('auth.errors.email.invalid'),
        ),
      );
      focusEmail.current = true;
      return;
    }
    setFieldError(null);
    mutation.mutate(parsed.data);
  };

  const again = () => {
    setEmail('');
    setFieldError(null);
    setFormError(null);
    returnedToForm.current = true;
    setSent(false);
    mutation.reset();
  };

  const returnedToForm = useRef(false);
  useEffect(() => {
    if (!sent && returnedToForm.current) emailRef.current?.focus();
  }, [sent]);

  return (
    <PageShell>
      <PageMeta title={tt('auth.forgot.title')} noindex />
      <div className="mx-auto max-w-md space-y-6">
        <Breadcrumbs
          items={[{ label: tt('breadcrumb.home'), to: '/' }, { label: tt('auth.forgot.title') }]}
        />
        <Card className="border-card/60 bg-card/80 backdrop-blur">
          <CardHeader>
            <h1
              tabIndex={-1}
              className="scroll-mt-20 font-semibold tracking-tight text-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              {tt('auth.forgot.title')}
            </h1>
            <p className="text-sm text-neutral-600 wrap-anywhere">{tt('auth.forgot.subtitle')}</p>
          </CardHeader>
          <CardContent>
            {sent ? (
              <div className="space-y-4">
                <p
                  ref={sentRef}
                  role="status"
                  tabIndex={-1}
                  className="scroll-mt-20 rounded-md border border-success-border bg-success-soft px-3 py-2 text-sm text-success wrap-anywhere focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                >
                  {tt('auth.forgot.sent')}
                </p>
                <p className="text-center text-xs text-muted">
                  <button
                    type="button"
                    onClick={again}
                    className="inline-flex min-h-6 items-center rounded-sm text-link hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  >
                    {tt('auth.forgot.again')}
                  </button>
                </p>
              </div>
            ) : (
              <form
                onSubmit={onSubmit}
                className="space-y-4"
                aria-busy={busy || undefined}
                noValidate
              >
                <div className="space-y-1 text-sm">
                  <label
                    htmlFor={emailId}
                    className="block text-xs font-medium uppercase tracking-widest text-muted"
                  >
                    {tt('auth.fields.email')}
                  </label>
                  <Input
                    ref={emailRef}
                    id={emailId}
                    type="email"
                    value={email}
                    onChange={(event) => {
                      setEmail(event.target.value);
                      if (fieldError) setFieldError(null);
                    }}
                    autoComplete="email"
                    aria-invalid={fieldError ? true : undefined}
                    aria-describedby={fieldError ? errorId : undefined}
                    className="scroll-mt-20"
                  />
                  {fieldError ? (
                    <p
                      key={fieldError.id}
                      id={errorId}
                      role="alert"
                      className="text-xs text-danger"
                    >
                      {fieldError.text}
                    </p>
                  ) : null}
                </div>

                {formError ? (
                  <p key={formError.id} role="alert" className={errorBoxClassName}>
                    {formError.text}
                  </p>
                ) : null}

                <Button
                  ref={submitRef}
                  type="submit"
                  className="w-full scroll-mt-20"
                  disabled={busy}
                >
                  {busy ? tt('auth.actions.submitting') : tt('auth.forgot.submit')}
                </Button>

                <p className="text-center text-xs text-muted">
                  <Link
                    to="/login"
                    className="inline-flex min-h-6 items-center rounded-sm text-link hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  >
                    {tt('auth.actions.toLogin')}
                  </Link>
                </p>
              </form>
            )}
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
});
