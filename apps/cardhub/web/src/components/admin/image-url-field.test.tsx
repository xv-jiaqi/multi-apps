import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { useRef, useState } from 'react';
import { rootStore } from '../../stores/root-store';
import { ImageUrlField } from './image-url-field';
import type { ImageUploadHandle } from '../image-upload-field';

vi.mock('../../lib/trpc', () => ({
  trpc: {
    uploads: {
      createPresignedPut: {
        useMutation: () => ({ mutateAsync: vi.fn(() => new Promise(() => undefined)) }),
      },
    },
  },
}));

function Harness({ kind }: { kind: 'card' | 'cover' }) {
  const [value, setValue] = useState('https://cdn.test/art.png');
  const handle = useRef<ImageUploadHandle | null>(null);
  return (
    <ImageUrlField
      id="img"
      label={kind === 'card' ? '卡图链接' : '封面图片链接'}
      value={value}
      onChange={setValue}
      onBlur={() => undefined}
      ratio={kind === 'card' ? '63:88' : '2:1'}
      kind={kind}
      slug="demo"
      upload={{ purpose: kind === 'card' ? 'card' : 'series', handleRef: handle }}
    />
  );
}

const imageProto = HTMLImageElement.prototype;
const completeDesc = Object.getOwnPropertyDescriptor(imageProto, 'complete');
const widthDesc = Object.getOwnPropertyDescriptor(imageProto, 'naturalWidth');

beforeEach(() => {
  // jsdom never loads images; report them as loaded so the preview <img> stays rendered.
  Object.defineProperty(imageProto, 'complete', { configurable: true, get: () => true });
  Object.defineProperty(imageProto, 'naturalWidth', { configurable: true, get: () => 100 });
});

afterEach(() => {
  if (completeDesc) Object.defineProperty(imageProto, 'complete', completeDesc);
  else Reflect.deleteProperty(imageProto, 'complete');
  if (widthDesc) Object.defineProperty(imageProto, 'naturalWidth', widthDesc);
  else Reflect.deleteProperty(imageProto, 'naturalWidth');
  rootStore.locale.setLocale('zh-CN');
});

describe('admin image field with upload (CH-208)', () => {
  it.each([
    ['zh-CN', '卡图预览'],
    ['en-US', 'Card art preview'],
  ] as const)(
    'announces the card preview as exactly the spec alt in %s (208-40)',
    (locale, alt) => {
      rootStore.locale.setLocale(locale);
      render(
        <MemoryRouter>
          <Harness kind="card" />
        </MemoryRouter>,
      );
      expect(screen.getByRole('img', { name: alt })).toBeInTheDocument();
    },
  );

  it.each([
    ['zh-CN', '封面预览'],
    ['en-US', 'Cover preview'],
  ] as const)('announces the cover preview as the spec alt in %s', (locale, alt) => {
    rootStore.locale.setLocale(locale);
    render(
      <MemoryRouter>
        <Harness kind="cover" />
      </MemoryRouter>,
    );
    expect(screen.getByRole('img', { name: alt })).toBeInTheDocument();
  });

  it.each(['card', 'cover'] as const)(
    'puts replace and remove under the %s preview, not in the input column (208-13)',
    (kind) => {
      render(
        <MemoryRouter>
          <Harness kind={kind} />
        </MemoryRouter>,
      );
      const figure = screen.getByRole('figure');
      const replace = within(figure).getByRole('button', { name: /^替换/ });
      const remove = within(figure).getByRole('button', { name: /^移除/ });
      const preview = within(figure).getByRole('img');
      expect(
        preview.compareDocumentPosition(replace) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        preview.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    },
  );
});
