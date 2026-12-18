import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { MemoryRouter } from 'react-router';
import { UPLOAD_SIZE_MAX } from '@repo/shared';
import { rootStore } from '../stores/root-store';
import {
  ImageUploadField,
  acceptedContentType,
  appendListingImageUrl,
  listingImageLines,
  megabytesOneDecimal,
  removeListingImageUrl,
  replaceListingImageUrl,
  type ImageUploadHandle,
} from './image-upload-field';

type PresignInput = { purpose: string; contentType: string; size: number };
type PresignResult = {
  uploadUrl: string;
  publicUrl: string;
  method: 'PUT';
  headers?: { 'Content-Type': string };
  objectKey: string;
  expiresAt: string;
};

const harness = vi.hoisted(() => ({
  presign: vi.fn<(input: PresignInput) => Promise<PresignResult>>(),
}));

vi.mock('../lib/trpc', () => ({
  trpc: {
    uploads: {
      createPresignedPut: {
        useMutation: () => ({ mutateAsync: harness.presign }),
      },
    },
  },
}));

type PutCall = { url: string; contentType: string | null; body: unknown };

class FakeXhr {
  static calls: PutCall[] = [];
  static status = 200;
  static mode: 'ok' | 'network' = 'ok';
  static hold = false;
  /** Status codes for the next PUTs, in order; falls back to `status`. */
  static statuses: number[] = [];
  static pending: FakeXhr[] = [];
  upload: {
    onprogress:
      | ((event: { lengthComputable: boolean; loaded: number; total: number }) => void)
      | null;
  } = {
    onprogress: null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  timeout = 0;
  private url = '';
  private contentType: string | null = null;
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    if (name.toLowerCase() === 'content-type') this.contentType = value;
  }
  send(body: unknown) {
    FakeXhr.calls.push({ url: this.url, contentType: this.contentType, body });
    if (FakeXhr.hold) {
      FakeXhr.pending.push(this);
      return;
    }
    setTimeout(() => this.finish(), 0);
  }
  finish() {
    if (FakeXhr.mode === 'network') {
      this.onerror?.();
      return;
    }
    this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 2 });
    this.status = FakeXhr.statuses.shift() ?? FakeXhr.status;
    this.onload?.();
  }
}

function signed(n: number): PresignResult {
  return {
    uploadUrl: 'https://storage.test/put/' + n + '?X-Amz-Signature=abc',
    publicUrl: 'https://cdn.test/listing/u/' + n + '.png',
    method: 'PUT',
    headers: { 'Content-Type': 'image/png' },
    objectKey: 'listing/u/' + n + '.png',
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
  };
}

function trpcError(code: string, appCode: string) {
  return Object.assign(new Error('server text that must not show'), { data: { code, appCode } });
}

function png(name = 'a.png', size = 1000, type = 'image/png') {
  const file = new File([new Uint8Array(Math.min(size, 16))], name, { type });
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

function ListingHarness({ initial = '' }: { initial?: string }) {
  const [raw, setRaw] = useState(initial);
  const [editCount, setEditCount] = useState(0);
  const urls = listingImageLines(raw);
  return (
    <div>
      <span id="lbl">实物图链接（可选）</span>
      <ImageUploadField
        id="up"
        purpose="listing"
        labelId="lbl"
        urls={urls}
        multiple
        maxCount={4}
        inlinePreviews
        urlEditCount={editCount}
        previewAlt={(index) => '实物图 ' + (index + 1)}
        onUploaded={(url, replaceIndex) =>
          setRaw((current) =>
            replaceIndex === null
              ? appendListingImageUrl(current, url)
              : replaceListingImageUrl(current, replaceIndex, url),
          )
        }
        onRemove={(index) => setRaw((current) => removeListingImageUrl(current, index))}
      />
      <textarea
        aria-label="urls"
        value={raw}
        onChange={(event) => {
          setRaw(event.target.value);
          setEditCount((count) => count + 1);
        }}
      />
    </div>
  );
}

function AdminHarness({ initial = '', onSubmit }: { initial?: string; onSubmit?: () => void }) {
  const [value, setValue] = useState(initial);
  const [editCount, setEditCount] = useState(0);
  const handle = useRef<ImageUploadHandle | null>(null);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (handle.current?.blockSubmitWhileUploading()) return;
        onSubmit?.();
      }}
    >
      <span id="lbl">封面图片链接</span>
      <ImageUploadField
        id="cover"
        purpose="series"
        labelId="lbl"
        urls={value.trim() ? [value.trim()] : []}
        urlEditCount={editCount}
        previewAlt={() => '封面预览'}
        handleRef={handle}
        onUploaded={(url) => setValue(url)}
        onRemove={() => setValue('')}
      />
      <input
        aria-label="cover"
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          setEditCount((count) => count + 1);
        }}
      />
      <button type="submit">save</button>
    </form>
  );
}

function fileInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector('input[type="file"]');
  if (!(input instanceof HTMLInputElement)) throw new Error('file input missing');
  return input;
}

async function pick(container: HTMLElement, files: File[]) {
  await userEvent.upload(fileInput(container), files);
}

beforeEach(() => {
  harness.presign.mockReset();
  FakeXhr.calls = [];
  FakeXhr.status = 200;
  FakeXhr.mode = 'ok';
  FakeXhr.hold = false;
  FakeXhr.statuses = [];
  FakeXhr.pending = [];
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  rootStore.locale.setLocale('zh-CN');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('listing image line helpers', () => {
  it('appends, replaces and removes the matching non-empty line', () => {
    expect(appendListingImageUrl('', 'https://a')).toBe('https://a');
    expect(appendListingImageUrl('https://a\n', 'https://b')).toBe('https://a\nhttps://b');
    const raw = 'https://a\n\nhttps://b\nhttps://c';
    expect(removeListingImageUrl(raw, 1)).toBe('https://a\n\nhttps://c');
    expect(replaceListingImageUrl(raw, 2, 'https://d')).toBe('https://a\n\nhttps://b\nhttps://d');
    expect(listingImageLines(raw)).toEqual(['https://a', 'https://b', 'https://c']);
  });
});

describe('acceptedContentType (208-20)', () => {
  it('accepts the three types and falls back to the extension only when type is empty', () => {
    expect(acceptedContentType({ name: 'a.jpg', type: 'image/jpeg', size: 1 })).toBe('image/jpeg');
    expect(acceptedContentType({ name: 'a.WEBP', type: '', size: 1 })).toBe('image/webp');
    expect(acceptedContentType({ name: 'a.gif', type: 'image/gif', size: 1 })).toBeNull();
    expect(acceptedContentType({ name: 'a.png', type: 'image/gif', size: 1 })).toBeNull();
    expect(acceptedContentType({ name: 'a.bmp', type: '', size: 1 })).toBeNull();
    expect(acceptedContentType({ name: 'a.png', type: 'image/png', size: 0 })).toBeNull();
  });
  it('formats the size with one decimal in MiB', () => {
    expect(megabytesOneDecimal(6_291_456)).toBe('6.0');
    expect(megabytesOneDecimal(5_500_000)).toBe('5.2');
  });
});

describe('ImageUploadField', () => {
  it('uploads a listing image and appends the public URL, announcing success', async () => {
    harness.presign.mockResolvedValue(signed(1));
    const { container } = render(
      <MemoryRouter>
        <ListingHarness initial="https://cdn.test/old.png" />
      </MemoryRouter>,
    );
    const choose = screen.getByRole('button', { name: '实物图链接（可选） 选择图片' });
    expect(choose).toBeInTheDocument();
    await pick(container, [png()]);
    await waitFor(() =>
      expect(screen.getByLabelText('urls')).toHaveValue(
        'https://cdn.test/old.png\nhttps://cdn.test/listing/u/1.png',
      ),
    );
    expect(harness.presign).toHaveBeenCalledWith({
      purpose: 'listing',
      contentType: 'image/png',
      size: 1000,
    });
    expect(FakeXhr.calls).toEqual([
      { url: signed(1).uploadUrl, contentType: 'image/png', body: expect.any(File) },
    ]);
    expect(screen.getByRole('status')).toHaveTextContent('图片已上传');
    expect(screen.getByRole('img', { name: '实物图 2' })).toBeInTheDocument();
  });

  it('rejects a wrong type without calling the API', async () => {
    const { container } = render(
      <MemoryRouter>
        <ListingHarness />
      </MemoryRouter>,
    );
    fireEvent.change(fileInput(container), {
      target: { files: [png('a.gif', 100, 'image/gif')] },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('只支持 JPG、PNG 和 WebP 图片');
    expect(harness.presign).not.toHaveBeenCalled();
  });

  it('rejects a file over 5,242,880 B and shows its size, without calling the API', async () => {
    const { container } = render(
      <MemoryRouter>
        <ListingHarness />
      </MemoryRouter>,
    );
    fireEvent.change(fileInput(container), {
      target: { files: [png('big.png', UPLOAD_SIZE_MAX + 1_048_576)] },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('图片最大 5 MB，这张是 6.0 MB');
    expect(harness.presign).not.toHaveBeenCalled();
  });

  it('accepts exactly 5,242,880 B', async () => {
    harness.presign.mockResolvedValue(signed(1));
    const { container } = render(
      <MemoryRouter>
        <ListingHarness />
      </MemoryRouter>,
    );
    fireEvent.change(fileInput(container), {
      target: { files: [png('max.png', UPLOAD_SIZE_MAX)] },
    });
    await waitFor(() => expect(harness.presign).toHaveBeenCalledTimes(1));
  });

  it('shows the fallback copy and a retry that asks for a new presigned URL when the PUT fails', async () => {
    harness.presign.mockResolvedValueOnce(signed(1)).mockResolvedValueOnce(signed(2));
    FakeXhr.status = 403;
    const { container } = render(
      <MemoryRouter>
        <AdminHarness initial="https://cdn.test/keep.png" />
      </MemoryRouter>,
    );
    await pick(container, [png()]);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('上传失败，请重试或粘贴图片链接');
    expect(screen.getByLabelText('cover')).toHaveValue('https://cdn.test/keep.png');
    FakeXhr.status = 200;
    await userEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() =>
      expect(screen.getByLabelText('cover')).toHaveValue('https://cdn.test/listing/u/2.png'),
    );
    expect(harness.presign).toHaveBeenCalledTimes(2);
  });

  it('shows the fallback copy on a network error', async () => {
    harness.presign.mockResolvedValue(signed(1));
    FakeXhr.mode = 'network';
    const { container } = render(
      <MemoryRouter>
        <AdminHarness />
      </MemoryRouter>,
    );
    await pick(container, [png()]);
    expect(await screen.findByRole('alert')).toHaveTextContent('上传失败，请重试或粘贴图片链接');
  });

  it('disables the upload entry for the page session when storage is not configured', async () => {
    harness.presign.mockRejectedValue(trpcError('PRECONDITION_FAILED', 'UPLOADS_NOT_CONFIGURED'));
    const { container } = render(
      <MemoryRouter>
        <AdminHarness />
      </MemoryRouter>,
    );
    await pick(container, [png()]);
    expect(await screen.findByRole('alert')).toHaveTextContent('上传暂不可用，请粘贴图片链接');
    expect(screen.getByRole('button', { name: /选择图片/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await userEvent.click(screen.getByRole('button', { name: /选择图片/ }));
    expect(harness.presign).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('cover')).toBeEnabled();
  });

  it('uses the shared rate-limit copy and never shows server text', async () => {
    harness.presign.mockRejectedValue(trpcError('TOO_MANY_REQUESTS', 'TOO_MANY_REQUESTS'));
    const { container } = render(
      <MemoryRouter>
        <AdminHarness />
      </MemoryRouter>,
    );
    await pick(container, [png()]);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('操作太频繁，请稍后再试');
    expect(alert).not.toHaveTextContent('server text');
  });

  it('shows progress while uploading and blocks submit with an alert', async () => {
    harness.presign.mockResolvedValue(signed(1));
    FakeXhr.hold = true;
    const onSubmit = vi.fn();
    const { container } = render(
      <MemoryRouter>
        <AdminHarness onSubmit={onSubmit} />
      </MemoryRouter>,
    );
    await pick(container, [png('cover.png')]);
    const progress = await screen.findByRole('progressbar', { name: '上传进度' });
    expect(progress).toBeInTheDocument();
    const choose = screen.getByRole('button', { name: /选择图片/ });
    expect(choose).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'save' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText('图片还在上传，请等上传完成')).toHaveAttribute('role', 'alert');
    expect(choose).toHaveFocus();
    FakeXhr.pending.forEach((xhr) => xhr.finish());
    await waitFor(() =>
      expect(screen.getByLabelText('cover')).toHaveValue('https://cdn.test/listing/u/1.png'),
    );
    await userEvent.click(screen.getByRole('button', { name: 'save' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('replaces and removes the admin value without touching other fields', async () => {
    harness.presign.mockResolvedValue(signed(3));
    const { container } = render(
      <MemoryRouter>
        <AdminHarness initial="gradient:blue" />
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole('button', { name: /替换/ }));
    await pick(container, [png()]);
    await waitFor(() =>
      expect(screen.getByLabelText('cover')).toHaveValue('https://cdn.test/listing/u/3.png'),
    );
    expect(harness.presign).toHaveBeenCalledWith({
      purpose: 'series',
      contentType: 'image/png',
      size: 1000,
    });
    await userEvent.click(screen.getByRole('button', { name: /移除/ }));
    expect(screen.getByLabelText('cover')).toHaveValue('');
  });

  it('keeps only the first 4 - n listing images and reports the extra ones', async () => {
    harness.presign.mockImplementation(async () => signed(FakeXhr.calls.length + 1));
    const { container } = render(
      <MemoryRouter>
        <ListingHarness
          initial={'https://cdn.test/1.png\nhttps://cdn.test/2.png\nhttps://cdn.test/3.png'}
        />
      </MemoryRouter>,
    );
    await pick(container, [png('a.png'), png('b.png')]);
    expect(await screen.findByRole('alert')).toHaveTextContent('最多 4 张图片');
    await waitFor(() => expect(harness.presign).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: /选择图片/ })).toBeDisabled());
  });

  it('keeps the too-many notice after the kept images finish uploading (208-24)', async () => {
    harness.presign.mockImplementation(async () => signed(FakeXhr.calls.length + 1));
    const { container } = render(
      <MemoryRouter>
        <ListingHarness
          initial={'https://cdn.test/1.png\nhttps://cdn.test/2.png\nhttps://cdn.test/3.png'}
        />
      </MemoryRouter>,
    );
    await pick(container, [png('a.png'), png('b.png')]);
    await waitFor(() =>
      expect(screen.getByLabelText('urls')).toHaveValue(
        'https://cdn.test/1.png\nhttps://cdn.test/2.png\nhttps://cdn.test/3.png\nhttps://cdn.test/listing/u/1.png',
      ),
    );
    expect(screen.getByRole('alert')).toHaveTextContent('最多 4 张图片');
    await userEvent.type(screen.getByLabelText('urls'), ' ');
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('keeps the not-configured notice when the user pastes a URL (208-23)', async () => {
    harness.presign.mockRejectedValue(trpcError('PRECONDITION_FAILED', 'UPLOADS_NOT_CONFIGURED'));
    const { container } = render(
      <MemoryRouter>
        <AdminHarness />
      </MemoryRouter>,
    );
    await pick(container, [png()]);
    expect(await screen.findByRole('alert')).toHaveTextContent('上传暂不可用，请粘贴图片链接');
    await userEvent.click(screen.getByLabelText('cover'));
    await userEvent.paste('https://cdn.test/x.png');
    expect(screen.getByLabelText('cover')).toHaveValue('https://cdn.test/x.png');
    expect(screen.getByRole('alert')).toHaveTextContent('上传暂不可用，请粘贴图片链接');
    expect(screen.getByRole('button', { name: /选择图片/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('retries the failed file and the files queued after it in a multi-select', async () => {
    harness.presign.mockImplementation(async () => signed(harness.presign.mock.calls.length));
    FakeXhr.statuses = [200, 403];
    const { container } = render(
      <MemoryRouter>
        <ListingHarness />
      </MemoryRouter>,
    );
    await pick(container, [png('a.png'), png('b.png'), png('c.png')]);
    expect(await screen.findByRole('alert')).toHaveTextContent('上传失败，请重试或粘贴图片链接');
    expect(FakeXhr.calls).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(FakeXhr.calls).toHaveLength(4));
    await waitFor(() =>
      expect(screen.getByLabelText('urls')).toHaveValue(
        'https://cdn.test/listing/u/1.png\nhttps://cdn.test/listing/u/3.png\nhttps://cdn.test/listing/u/4.png',
      ),
    );
    expect(harness.presign).toHaveBeenCalledTimes(4);
  });

  it('removes only the matching listing line', async () => {
    render(
      <MemoryRouter>
        <ListingHarness initial={'https://cdn.test/1.png\nhttps://cdn.test/2.png'} />
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole('button', { name: '移除实物图 1' }));
    expect(screen.getByLabelText('urls')).toHaveValue('https://cdn.test/2.png');
  });

  it('uses English copy', async () => {
    rootStore.locale.setLocale('en-US');
    render(
      <MemoryRouter>
        <ListingHarness />
      </MemoryRouter>,
    );
    expect(
      screen.getByRole('button', { name: '实物图链接（可选） Choose image' }),
    ).toBeInTheDocument();
    expect(screen.getByText('JPG, PNG, or WebP, up to 5 MB')).toBeInTheDocument();
  });
});
