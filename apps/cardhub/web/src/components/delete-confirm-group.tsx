import { useId, useState, type RefObject } from 'react';
import { DeleteReasonField } from './delete-reason-field';
import { useStores } from '../stores/root-store';

export function DeleteConfirmGroup({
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
