import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { observer } from 'mobx-react-lite';
import { Button, Card, CardContent, CardHeader } from '@repo/ui-web';
import { APP_ERROR_CODES, passwordSchema, t } from '@repo/shared';
import { PageShell } from '../components/page-shell';
import { Breadcrumbs } from '../components/breadcrumbs';
import { PageMeta } from '../components/page-meta';
import { useStores } from '../stores/root-store';
import { trpc } from '../lib/trpc';
import { readTrpcErrorField, useNoReferrer } from '../lib/email-links';
import { PasswordField } from './me-password';

type Notice = { id: number; text: string };

const NEW_ID = 'reset-password-new';
const CONFIRM_ID = 'reset-password-confirm';

export const ResetPasswordPage = observer(function ResetPasswordPage() {
  const navigate = useNavigate();
  const { locale, session } = useStores();
  const tt = (key: string, vars?: Record<string, string | number>) => t(locale.locale, key, vars);
  const [params] = useSearchParams();
  const token = params.get('token')?.trim() ?? '';
  useNoReferrer();

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ next?: Notice; confirm?: Notice }>({});
  const [formError, setFormError] = useState<Notice | null>(null);
  const [invalidLink, setInvalidLink] = useState(token === '');
  const noticeSeq = useRef(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const focusField = useRef<string | null>(null);
  const focusSubmit = useRef(false);

  const nextNotice = (text: string): Notice => {
    noticeSeq.current += 1;
    return { id: noticeSeq.current, text };
  };

  const mutation = trpc.auth.resetPassword.useMutation({
    onSuccess() {
      // 4-5: every old session is revoked on the server; drop the local one too.
      session.signOut();
      navigate('/login', { replace: true, state: { notice: 'passwordReset' } });
    },
    onError(error) {
      const appCode = readTrpcErrorField(error, 'appCode');
      if (appCode === APP_ERROR_CODES.EMAIL_TOKEN_INVALID) {
        setInvalidLink(true);
        return;
      }
      if (
        appCode === APP_ERROR_CODES.TOO_MANY_REQUESTS ||
        readTrpcErrorField(error, 'code') === 'TOO_MANY_REQUESTS'
      ) {
        setFormError(nextNotice(tt('error.app.TOO_MANY_REQUESTS')));
      } else {
        setFormError(nextNotice(tt('auth.reset.failed')));
      }
      focusSubmit.current = true;
    },
  });
  const busy = mutation.isPending;

  useEffect(() => {
    if (invalidLink) headingRef.current?.focus();
  }, [invalidLink]);

  useEffect(() => {
    if (!focusField.current) return;
    document.getElementById(focusField.current)?.focus();
    focusField.current = null;
  }, [fieldErrors]);

  useEffect(() => {
    if (focusSubmit.current && !busy) {
      focusSubmit.current = false;
      submitRef.current?.focus();
    }
  }, [formError, busy]);

  const fieldLabel = (label: string) => (locale.locale === 'en-US' ? label.toLowerCase() : label);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const nextErrors: { next?: Notice; confirm?: Notice } = {};
    const parsed = passwordSchema.safeParse(newPassword);
    if (!parsed.success) {
      const code = parsed.error.issues[0]?.code;
      nextErrors.next = nextNotice(
        code === 'too_big' ? tt('me.password.errors.tooLong') : tt('auth.errors.password.short'),
      );
    }
    if (!confirmPassword) nextErrors.confirm = nextNotice(tt('me.password.errors.confirmRequired'));
    else if (confirmPassword !== newPassword) {
      nextErrors.confirm = nextNotice(tt('me.password.errors.mismatch'));
    }
    setFieldErrors(nextErrors);
    setFormError(null);
    if (nextErrors.next) {
      focusField.current = NEW_ID;
      return;
    }
    if (nextErrors.confirm) {
      focusField.current = CONFIRM_ID;
      return;
    }
    mutation.mutate({ token, newPassword });
  };

  const titleKey = invalidLink ? 'auth.reset.invalidTitle' : 'auth.reset.title';

  return (
    <PageShell>
      <PageMeta title={tt(titleKey)} noindex />
      <div className="mx-auto max-w-md space-y-6">
        <Breadcrumbs
          items={[{ label: tt('breadcrumb.home'), to: '/' }, { label: tt('auth.reset.title') }]}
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
            {invalidLink ? null : (
              <p className="text-sm text-neutral-600 wrap-anywhere">{tt('auth.reset.subtitle')}</p>
            )}
          </CardHeader>
          <CardContent>
            {invalidLink ? (
              <div className="space-y-4">
                <p className="text-sm text-neutral-700 wrap-anywhere">
                  {tt('error.app.EMAIL_TOKEN_INVALID')}
                </p>
                <Button asChild className="w-full">
                  <Link to="/forgot-password">{tt('auth.reset.requestAgain')}</Link>
                </Button>
              </div>
            ) : (
              <form
                onSubmit={onSubmit}
                className="space-y-5"
                aria-busy={busy || undefined}
                noValidate
              >
                <PasswordField
                  key={fieldErrors.next?.id ?? 'next'}
                  id={NEW_ID}
                  label={tt('me.password.new')}
                  value={newPassword}
                  onChange={(value) => {
                    setNewPassword(value);
                    if (fieldErrors.next) setFieldErrors((c) => ({ ...c, next: undefined }));
                  }}
                  autoComplete="new-password"
                  error={fieldErrors.next?.text}
                  hint={tt('me.password.newHint')}
                  showLabel={tt('me.password.show', { field: fieldLabel(tt('me.password.new')) })}
                  hideLabel={tt('me.password.hide', { field: fieldLabel(tt('me.password.new')) })}
                />
                <PasswordField
                  key={fieldErrors.confirm?.id ?? 'confirm'}
                  id={CONFIRM_ID}
                  label={tt('me.password.confirm')}
                  value={confirmPassword}
                  onChange={(value) => {
                    setConfirmPassword(value);
                    if (fieldErrors.confirm) setFieldErrors((c) => ({ ...c, confirm: undefined }));
                  }}
                  autoComplete="new-password"
                  error={fieldErrors.confirm?.text}
                  showLabel={tt('me.password.show', {
                    field: fieldLabel(tt('me.password.confirm')),
                  })}
                  hideLabel={tt('me.password.hide', {
                    field: fieldLabel(tt('me.password.confirm')),
                  })}
                />

                {formError ? (
                  <p
                    key={formError.id}
                    role="alert"
                    className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
                  >
                    {formError.text}
                  </p>
                ) : null}

                <Button
                  ref={submitRef}
                  type="submit"
                  className="w-full scroll-mt-20"
                  disabled={busy}
                >
                  {busy ? tt('auth.reset.submitting') : tt('auth.reset.submit')}
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
});
