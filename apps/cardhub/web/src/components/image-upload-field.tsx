import { useEffect, useImperativeHandle, useRef, useState, type DragEvent, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { observer } from 'mobx-react-lite';
import { Button, cn } from '@repo/ui-web';
import {
  APP_ERROR_CODES,
  UPLOAD_CONTENT_TYPES,
  UPLOAD_SIZE_MAX,
  t,
  type UploadContentType,
  type UploadPurpose,
} from '@repo/shared';
import { useStores } from '../stores/root-store';
import { trpc } from '../lib/trpc';
import { useAppMutationError } from '../lib/app-mutation-error';

/** CH-208 §6: the field value stays in the existing URL input; these edit its lines. */
export function listingImageLines(raw: string): string[] {
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

export function appendListingImageUrl(raw: string, url: string): string {
  const base = raw.replace(/\s+$/, '');
  return base.length === 0 ? url : base + '\n' + url;
}

function editListingLine(raw: string, index: number, replacement: string | null): string {
  let seen = -1;
  const out: string[] = [];
  for (const line of raw.split('\n')) {
    if (line.trim().length === 0) {
      out.push(line);
      continue;
    }
    seen += 1;
    if (seen !== index) out.push(line);
    else if (replacement !== null) out.push(replacement);
  }
  return out.join('\n');
}

export function removeListingImageUrl(raw: string, index: number): string {
  return editListingLine(raw, index, null);
}

export function replaceListingImageUrl(raw: string, index: number, url: string): string {
  return editListingLine(raw, index, url);
}

const EXTENSION_TYPES: ReadonlyArray<{ ext: string; type: UploadContentType }> = [
  { ext: '.jpg', type: 'image/jpeg' },
  { ext: '.jpeg', type: 'image/jpeg' },
  { ext: '.png', type: 'image/png' },
  { ext: '.webp', type: 'image/webp' },
];

/** 208-20: the declared content type, or null when the file is not an accepted image. */
export function acceptedContentType(file: {
  name: string;
  type: string;
  size: number;
}): UploadContentType | null {
  if (file.size === 0) return null;
  if (file.type !== '') return UPLOAD_CONTENT_TYPES.find((type) => type === file.type) ?? null;
  const name = file.name.toLowerCase();
  return EXTENSION_TYPES.find((entry) => name.endsWith(entry.ext))?.type ?? null;
}

/** 208-21: one decimal, 1 MB = 1,048,576 B. */
export function megabytesOneDecimal(bytes: number): string {
  return (bytes / 1_048_576).toFixed(1);
}

const PUT_TIMEOUT_MS = 120_000;

type PutResult = 'ok' | 'failed';

/** PUT the bytes and report upload progress (fetch has no upload progress, XHR does). */
export function putWithProgress(input: {
  url: string;
  file: Blob;
  contentType: string;
  onProgress: (percent: number) => void;
}): Promise<PutResult> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', input.url, true);
    xhr.timeout = PUT_TIMEOUT_MS;
    xhr.setRequestHeader('Content-Type', input.contentType);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        input.onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      }
    };
    xhr.onload = () => resolve(xhr.status >= 200 && xhr.status < 300 ? 'ok' : 'failed');
    xhr.onerror = () => resolve('failed');
    xhr.ontimeout = () => resolve('failed');
    xhr.onabort = () => resolve('failed');
    xhr.send(input.file);
  });
}

function readErrorField(error: unknown, field: 'appCode'): string | undefined {
  if (typeof error !== 'object' || error === null || !('data' in error)) return undefined;
  const data = error.data;
  if (typeof data !== 'object' || data === null || !(field in data)) return undefined;
  const value: unknown = Reflect.get(data, field);
  return typeof value === 'string' ? value : undefined;
}

type Notice = { id: number; text: string };
type RetryTarget = { files: File[]; replaceIndex: number | null };
type UploadError =
  | { kind: 'message'; notice: Notice; retry: RetryTarget | null }
  | { kind: 'notConfigured'; notice: Notice };
type Phase = { kind: 'idle' } | { kind: 'uploading'; name: string; percent: number };
type FocusTarget = { kind: 'choose' } | { kind: 'replace'; index: number } | null;

export type ImageUploadHandle = {
  /** 208-25: true (and shows the alert, moves focus) when a submit must be blocked. */
  blockSubmitWhileUploading: () => boolean;
};

export type ImageUploadFieldProps = {
  id: string;
  purpose: UploadPurpose;
  /** id of the visible field title, used in the button's accessible name. */
  labelId: string;
  /** Current images: listing has one per line, admin zero or one. */
  urls: string[];
  multiple?: boolean;
  maxCount?: number;
  previewAlt: (index: number) => string;
  onUploaded: (publicUrl: string, replaceIndex: number | null) => void;
  onRemove: (index: number) => void;
  /**
   * Bumped by the URL input's own onChange (a user edit). A change clears the upload
   * error and the too-many notice (208-24), except the session-long not-configured
   * notice (208-23). Write-backs from this component never bump it.
   */
  urlEditCount?: number;
  /** Listing renders its own thumbnail row with replace / remove under each. */
  inlinePreviews?: boolean;
  /**
   * Admin (208-13): render replace / remove into this element, placed under the preview,
   * instead of under the drop zone. Null while the host is not mounted yet.
   */
  actionsContainer?: HTMLElement | null;
  /** Heading above the inline preview list (existing trade preview heading). */
  previewHeading?: string;
  /** Text of the fallback link when an inline preview fails to load. */
  previewFallback?: (index: number) => string;
  handleRef?: Ref<ImageUploadHandle>;
  /** Lets the URL input describe itself with the upload error (208-59). */
  onDescribedByChange?: (ids: string | undefined) => void;
};

export const ImageUploadField = observer(function ImageUploadField(props: ImageUploadFieldProps) {
  const {
    id,
    purpose,
    labelId,
    urls,
    multiple = false,
    maxCount = 1,
    previewAlt,
    onUploaded,
    onRemove,
    urlEditCount = 0,
    inlinePreviews = false,
    actionsContainer,
    previewHeading,
    previewFallback,
    handleRef,
    onDescribedByChange,
  } = props;
  const { locale } = useStores();
  const tt = (key: string, vars?: Record<string, string | number>) => t(locale.locale, key, vars);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const chooseRef = useRef<HTMLButtonElement | null>(null);
  const replaceRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const replaceIndexRef = useRef<number | null>(null);
  const noticeSeq = useRef(0);
  const pendingFocus = useRef<FocusTarget>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<UploadError | null>(null);
  const [tooMany, setTooMany] = useState<Notice | null>(null);
  const [success, setSuccess] = useState<Notice | null>(null);
  const [started, setStarted] = useState<Notice | null>(null);
  const [blocked, setBlocked] = useState<Notice | null>(null);
  const [notConfigured, setNotConfigured] = useState(false);
  const presign = trpc.uploads.createPresignedPut.useMutation();
  const presentError = useAppMutationError();
  const uploading = phase.kind === 'uploading';
  const lastUrlEditCount = useRef(urlEditCount);

  const nextNotice = (text: string): Notice => {
    noticeSeq.current += 1;
    return { id: noticeSeq.current, text };
  };

  // 208-24: only an explicit user edit of the URL clears these; the component's own
  // write-back of publicUrl changes the value but not urlEditCount.
  useEffect(() => {
    if (lastUrlEditCount.current === urlEditCount) return;
    lastUrlEditCount.current = urlEditCount;
    clearOnUserUrlChange();
  }, [urlEditCount]);

  // 208-63: after the DOM settles, return focus to the choose or replace button.
  useEffect(() => {
    const target = pendingFocus.current;
    if (!target || uploading) return;
    pendingFocus.current = null;
    const choose = chooseRef.current;
    const replace = target.kind === 'replace' ? replaceRefs.current[target.index] : null;
    if (replace && !notConfigured) replace.focus();
    else if (choose && !choose.disabled) choose.focus();
    else replaceRefs.current.find((el) => el !== null)?.focus();
  });

  const errorId = id + '-upload-error';
  const blockedId = id + '-upload-blocked';
  const hintId = id + '-upload-hint';
  const describedBy =
    [hintId, error ? errorId : undefined, blocked ? blockedId : undefined]
      .filter((value): value is string => Boolean(value))
      .join(' ') || undefined;
  const urlDescribedBy =
    [error ? errorId : undefined, blocked ? blockedId : undefined]
      .filter((value): value is string => Boolean(value))
      .join(' ') || undefined;

  useEffect(() => {
    onDescribedByChange?.(urlDescribedBy);
  }, [urlDescribedBy, onDescribedByChange]);

  useImperativeHandle(
    handleRef,
    () => ({
      blockSubmitWhileUploading: () => {
        if (!uploading) return false;
        setBlocked(nextNotice(tt('upload.stillUploading')));
        chooseRef.current?.focus();
        return true;
      },
    }),
    [uploading, locale.locale],
  );

  const clearOnUserUrlChange = () => {
    setError((current) => (current?.kind === 'notConfigured' ? current : null));
    setTooMany(null);
  };

  const fail = (text: string, retry: RetryTarget | null) => {
    setError({ kind: 'message', notice: nextNotice(text), retry });
  };

  const uploadOne = async ({
    file,
    contentType,
    replaceIndex,
    retryFiles,
  }: {
    file: File;
    contentType: UploadContentType;
    replaceIndex: number | null;
    /** The failed file followed by the queued files not uploaded yet. */
    retryFiles: File[];
  }): Promise<boolean> => {
    setPhase({ kind: 'uploading', name: file.name, percent: 0 });
    setStarted(nextNotice(tt('upload.uploading', { name: file.name, percent: 0 })));
    let signed;
    try {
      signed = await presign.mutateAsync({ purpose, contentType, size: file.size });
    } catch (err: unknown) {
      const appCode = readErrorField(err, 'appCode');
      if (appCode === APP_ERROR_CODES.UPLOADS_NOT_CONFIGURED) {
        setNotConfigured(true);
        setError({ kind: 'notConfigured', notice: nextNotice(tt('upload.notConfigured')) });
        return false;
      }
      const message = presentError(err);
      if (message === null) return false; // session expired: redirected to login
      if (appCode === APP_ERROR_CODES.USER_BANNED) {
        fail(message, null);
        return false;
      }
      if (appCode === APP_ERROR_CODES.TOO_MANY_REQUESTS) {
        fail(tt('error.app.TOO_MANY_REQUESTS'), { files: retryFiles, replaceIndex });
        return false;
      }
      fail(tt('upload.error.failed'), { files: retryFiles, replaceIndex });
      return false;
    }
    const outcome = await putWithProgress({
      url: signed.uploadUrl,
      file,
      contentType: signed.headers?.['Content-Type'] ?? contentType,
      onProgress: (percent) =>
        setPhase((current) => (current.kind === 'uploading' ? { ...current, percent } : current)),
    });
    if (outcome === 'failed') {
      fail(tt('upload.error.failed'), { files: retryFiles, replaceIndex });
      return false;
    }
    onUploaded(signed.publicUrl, replaceIndex);
    return true;
  };

  const run = async (files: File[], replaceIndex: number | null) => {
    setError(null);
    setTooMany(null);
    setBlocked(null);
    setSuccess(null);
    let queue = files;
    if (replaceIndex === null && multiple) {
      const remaining = Math.max(0, maxCount - urls.length);
      if (files.length > remaining) {
        setTooMany(nextNotice(tt('trade.publish.error.tooManyImages')));
        queue = files.slice(0, remaining);
      }
    } else if (replaceIndex === null) {
      queue = files.slice(0, 1);
    } else {
      queue = files.slice(0, 1);
    }
    pendingFocus.current =
      replaceIndex !== null ? { kind: 'replace', index: replaceIndex } : { kind: 'choose' };
    if (queue.length === 0) return;
    for (const file of queue) {
      if (acceptedContentType(file) === null) {
        fail(tt('upload.error.type'), null);
        return;
      }
      if (file.size > UPLOAD_SIZE_MAX) {
        fail(tt('upload.error.tooLarge', { size: megabytesOneDecimal(file.size) }), null);
        return;
      }
    }
    let allOk = true;
    for (const [index, file] of queue.entries()) {
      const contentType = acceptedContentType(file);
      if (contentType === null) break;
      const ok = await uploadOne({
        file,
        contentType,
        replaceIndex,
        retryFiles: queue.slice(index),
      });
      if (!ok) {
        allOk = false;
        break;
      }
    }
    setPhase({ kind: 'idle' });
    if (allOk) setSuccess(nextNotice(tt('upload.success')));
  };

  const onFiles = (list: FileList | null) => {
    const files = list ? Array.from(list) : [];
    const replaceIndex = replaceIndexRef.current;
    replaceIndexRef.current = null;
    if (inputRef.current) inputRef.current.value = '';
    if (files.length === 0) return;
    void run(files, replaceIndex);
  };

  const openPicker = (replaceIndex: number | null) => {
    if (uploading || notConfigured) return;
    replaceIndexRef.current = replaceIndex;
    inputRef.current?.click();
  };

  const full = multiple ? urls.length >= maxCount : false;
  const entryOff = notConfigured || full;

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (uploading || entryOff) return;
    replaceIndexRef.current = null;
    onFiles(event.dataTransfer.files);
  };

  const actions = (index: number) => (
    <div className="flex flex-wrap gap-2">
      <Button
        ref={(el) => {
          replaceRefs.current[index] = el;
        }}
        type="button"
        variant="outline"
        size="sm"
        className="scroll-mt-24 aria-disabled:opacity-50"
        aria-disabled={uploading || notConfigured || undefined}
        onClick={() => openPicker(index)}
      >
        {tt('upload.replace')}
        <span className="sr-only">{' ' + previewAlt(index)}</span>
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="scroll-mt-24 aria-disabled:opacity-50"
        aria-disabled={uploading || undefined}
        onClick={() => {
          if (uploading) return;
          onRemove(index);
          clearOnUserUrlChange();
          pendingFocus.current = { kind: 'choose' };
        }}
      >
        {tt('upload.remove')}
        <span className="sr-only">{' ' + previewAlt(index)}</span>
      </Button>
    </div>
  );

  return (
    <div className="space-y-2">
      <div
        className={cn(
          'flex flex-col items-center gap-2 rounded-md border border-dashed border-input bg-card p-4 text-center',
          dragging && 'border-brand-600 bg-accent-soft',
        )}
        onDragOver={(event) => {
          event.preventDefault();
          if (!uploading && !entryOff) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <input
          ref={inputRef}
          type="file"
          tabIndex={-1}
          aria-hidden="true"
          accept="image/jpeg,image/png,image/webp"
          multiple={multiple || undefined}
          className="sr-only"
          onChange={(event) => onFiles(event.target.files)}
        />
        <Button
          ref={chooseRef}
          id={id + '-upload-choose'}
          type="button"
          variant="outline"
          className="scroll-mt-24 aria-disabled:opacity-50"
          disabled={full || undefined}
          aria-disabled={uploading || notConfigured || undefined}
          aria-labelledby={labelId + ' ' + id + '-upload-choose'}
          aria-describedby={describedBy}
          onClick={() => openPicker(null)}
        >
          {tt('upload.choose')}
        </Button>
        {dragging ? (
          <p className="text-sm text-muted">{tt('upload.dropHint')}</p>
        ) : (
          <p className="hidden text-sm text-muted sm:block">{tt('upload.dragHint')}</p>
        )}
      </div>
      <p id={hintId} className="text-xs text-muted">
        {tt('upload.formatHint')}
      </p>
      {phase.kind === 'uploading' ? (
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <progress
              max={100}
              value={phase.percent}
              aria-label={tt('upload.progressLabel')}
              className="h-2 w-full accent-brand-600"
            />
            <span className="text-xs text-muted">{phase.percent}%</span>
          </div>
          <p className="text-xs text-muted wrap-anywhere">
            {tt('upload.uploading', { name: phase.name, percent: phase.percent })}
          </p>
        </div>
      ) : null}
      {error ? (
        error.kind === 'notConfigured' ? (
          <p
            key={error.notice.id}
            id={errorId}
            role="alert"
            className="rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-xs text-warning"
          >
            {error.notice.text}
          </p>
        ) : (
          <div
            key={error.notice.id}
            id={errorId}
            role="alert"
            className="flex flex-wrap items-center gap-2"
          >
            <p className="text-xs text-danger">{error.notice.text}</p>
            {error.retry ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="scroll-mt-24"
                onClick={() => {
                  const target = error.retry;
                  if (target) void run(target.files, target.replaceIndex);
                }}
              >
                {tt('upload.retry')}
              </Button>
            ) : null}
          </div>
        )
      ) : null}
      {tooMany ? (
        <p key={tooMany.id} role="alert" className="text-xs text-danger">
          {tooMany.text}
        </p>
      ) : null}
      {blocked ? (
        <p key={blocked.id} id={blockedId} role="alert" className="text-xs text-danger">
          {blocked.text}
        </p>
      ) : null}
      <p role="status" data-upload-status="" className="sr-only">
        {success ? (
          <span key={success.id}>{success.text}</span>
        ) : started && uploading ? (
          <span key={started.id}>{started.text}</span>
        ) : null}
      </p>
      {inlinePreviews && urls.length > 0 ? (
        <div>
          {previewHeading ? (
            <p className="mb-2 text-xs font-medium text-neutral-600">{previewHeading}</p>
          ) : null}
          <ul className="flex flex-wrap gap-3">
            {urls.slice(0, maxCount).map((url, index) => (
              <li key={url + '-' + index} className="space-y-1">
                <div className="size-16 overflow-hidden rounded-md bg-neutral-100 ring-1 ring-black/5">
                  <PreviewThumb
                    url={url}
                    alt={previewAlt(index)}
                    fallback={previewFallback ? previewFallback(index) : previewAlt(index)}
                  />
                </div>
                {actions(index)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {!inlinePreviews && urls.length > 0 && actionsContainer === undefined ? actions(0) : null}
      {!inlinePreviews && urls.length > 0 && actionsContainer
        ? createPortal(actions(0), actionsContainer)
        : null}
    </div>
  );
});

/** Same fallback as the previous trade preview: a failed https image becomes a text link. */
function PreviewThumb({ url, alt, fallback }: { url: string; alt: string; fallback: string }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = failedSrc === url;
  const setFailed = (value: boolean) => setFailedSrc(value ? url : null);
  const https = url.toLowerCase().startsWith('https://');
  const className =
    'flex size-full items-center justify-center px-1 text-center text-xs text-link wrap-anywhere';
  if (failed && https) {
    return (
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className={className + ' hover:underline'}
      >
        {fallback}
      </a>
    );
  }
  if (!https) {
    return <span className={className}>{fallback}</span>;
  }
  return (
    <img
      ref={(img) => {
        if (img?.complete && img.naturalWidth === 0) setFailed(true);
      }}
      src={url}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      className="size-full object-cover"
      onError={() => setFailed(true)}
    />
  );
}
