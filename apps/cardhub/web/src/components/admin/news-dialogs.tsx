import { useEffect, useRef, useState, type FormEvent } from 'react';
import { observer } from 'mobx-react-lite';
import { NEWS_CATEGORY_NAME_MAX, t } from '@repo/shared';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
} from '@repo/ui-web';
import { newsAdminCode, serverFieldErrors, trpcCode } from '../../lib/news-admin';
import { trpc } from '../../lib/trpc';
import { useStores } from '../../stores/root-store';
import { AdminField } from './admin-field';
import { isAccessRevoked, validateRequiredText, validateSlug } from './catalog-utils';

/** Delete confirmation, same shape as DeleteReleaseDialog: focus starts on Cancel (CH-214 §6-5). */
export function NewsDeleteDialog({
  open,
  title,
  description,
  busy,
  error,
  onOpenChange,
  onConfirm,
  onCloseAutoFocus,
}: {
  open: boolean;
  title: string;
  description: string;
  busy: boolean;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { locale } = useStores();
  const tt = (key: string) => t(locale.locale, key);
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <AlertDialogContent
        size="sm"
        variant="destructive"
        busy={busy}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelRef.current?.focus();
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {error ? (
          <p
            role="alert"
            className="mt-4 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-sm text-danger"
          >
            {error}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button ref={cancelRef} type="button" variant="outline" disabled={busy}>
              {tt('admin.cancel')}
            </Button>
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            aria-disabled={busy || undefined}
            aria-busy={busy || undefined}
            onClick={() => {
              if (busy) return;
              onConfirm();
            }}
          >
            {busy ? tt('admin.deleting') : tt('admin.action.delete')}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export type NewsCategoryRow = {
  id: string;
  slug: string;
  name: string;
  sortOrder: number;
  articleCount: number;
};

/** Parses the sort order field. Empty is 0, as on the server default. */
function parseSortOrder(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return 0;
  if (!/^-?\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= -2_147_483_648 && value <= 2_147_483_647
    ? value
    : null;
}

/**
 * New or edit category (CH-214 §6-6). The slug is read-only when editing. Esc
 * or Cancel closes; the caller returns focus to the trigger.
 */
export const NewsCategoryDialog = observer(function NewsCategoryDialog({
  editing,
  open,
  onOpenChange,
  onSaved,
  onForbidden,
  onCloseAutoFocus,
}: {
  editing: NewsCategoryRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (name: string) => void;
  onForbidden: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { locale } = useStores();
  const tt = (key: string) => t(locale.locale, key);
  const create = trpc.admin.newsCategories.create.useMutation();
  const update = trpc.admin.newsCategories.update.useMutation();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [sortOrder, setSortOrder] = useState('0');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const slugRef = useRef<HTMLInputElement>(null);
  const sortRef = useRef<HTMLInputElement>(null);
  const saving = create.isPending || update.isPending;

  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? '');
    setSlug(editing?.slug ?? '');
    setSortOrder(String(editing?.sortOrder ?? 0));
    setErrors({});
    setFormError(null);
  }, [editing, open]);

  const focusFirst = (next: Record<string, string>) => {
    if (next.name) nameRef.current?.focus();
    else if (next.slug) slugRef.current?.focus();
    else if (next.sortOrder) sortRef.current?.focus();
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setFormError(null);
    const next: Record<string, string> = {};
    const nameError = validateRequiredText(
      name,
      NEWS_CATEGORY_NAME_MAX,
      locale.locale,
      'name_too_long',
    );
    if (nameError)
      next.name = name.trim() ? nameError : t(locale.locale, 'error.field.name_required');
    if (!editing) {
      const slugError = validateSlug(slug, locale.locale);
      if (slugError) next.slug = slugError;
    }
    const order = parseSortOrder(sortOrder);
    if (order === null) next.sortOrder = t(locale.locale, 'error.field.invalid_type');
    setErrors(next);
    if (Object.keys(next).length > 0) {
      focusFirst(next);
      return;
    }
    const input = {
      slug: editing ? editing.slug : slug.trim(),
      name: name.trim(),
      sortOrder: order ?? 0,
    };
    try {
      if (editing) await update.mutateAsync(input);
      else await create.mutateAsync(input);
      onSaved(input.name);
    } catch (error) {
      if (isAccessRevoked(error)) {
        onForbidden();
        return;
      }
      if (newsAdminCode(error) === 'SLUG_TAKEN') {
        setErrors({ slug: tt('admin.error.slugTaken') });
        slugRef.current?.focus();
        return;
      }
      const fields = serverFieldErrors(locale.locale, error, ['name', 'slug', 'sortOrder']);
      if (Object.keys(fields).length > 0) {
        setErrors(fields);
        focusFirst(fields);
        return;
      }
      setFormError(trpcCode(error) === 'NOT_FOUND' ? tt('state.notFound') : tt('admin.saveFailed'));
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent size="sm" closeLabel={tt('state.close')} onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>
            {editing ? tt('admin.news.categoryEdit') : tt('admin.news.categoryNew')}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {editing ? editing.name : tt('admin.news.categoryNew')}
          </DialogDescription>
        </DialogHeader>
        <form className="mt-4 space-y-4" noValidate onSubmit={(event) => void onSubmit(event)}>
          <AdminField
            id="news-category-name"
            label={tt('admin.field.name')}
            error={errors.name || undefined}
            count={name.length}
            max={NEWS_CATEGORY_NAME_MAX}
          >
            <Input
              ref={nameRef}
              value={name}
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
            />
          </AdminField>
          <AdminField
            id="news-category-slug"
            label={tt('admin.field.slug')}
            hint={editing ? tt('admin.news.slugLocked') : tt('admin.field.slugHint')}
            error={errors.slug || undefined}
          >
            <Input
              ref={slugRef}
              value={slug}
              readOnly={editing !== null}
              autoComplete="off"
              className="font-mono"
              onChange={(event) => setSlug(event.target.value)}
            />
          </AdminField>
          <AdminField
            id="news-category-sort"
            label={tt('admin.field.sortOrder')}
            error={errors.sortOrder || undefined}
          >
            <Input
              ref={sortRef}
              value={sortOrder}
              inputMode="numeric"
              autoComplete="off"
              onChange={(event) => setSortOrder(event.target.value)}
            />
          </AdminField>
          {formError ? (
            <p
              role="alert"
              className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-sm text-danger"
            >
              {formError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              {tt('admin.cancel')}
            </Button>
            <Button
              type="submit"
              aria-disabled={saving || undefined}
              aria-busy={saving || undefined}
            >
              {saving ? tt('admin.form.saving') : tt('admin.form.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
});
