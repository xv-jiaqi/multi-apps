// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const taro = vi.hoisted(() => ({
  getEnv: vi.fn(() => 'WEB'),
  ENV_TYPE: { WEB: 'WEB', WEAPP: 'WEAPP' },
  pxTransform: (size: number) => `${size}px`,
}));

vi.mock('@tarojs/taro', () => ({ default: taro, ...taro }));
vi.mock('@tarojs/components', () => import('../test-stubs/taro-dom'));

import { Field } from '@repo/ui-mini';

afterEach(() => {
  cleanup();
  taro.getEnv.mockReturnValue('WEB');
});

function renderField(props: { error?: string | null; label?: string } = {}) {
  return render(
    <Field
      label={props.label ?? 'Email'}
      value=""
      placeholder="alice@cardhub.test"
      onInput={() => undefined}
      error={props.error}
    />,
  );
}

describe('ui-mini Field label association (CH-258 §5 v1.1)', () => {
  it('H5: the visible label names the input, not the placeholder', () => {
    renderField();
    const input = screen.getByLabelText('Email');
    expect(input.tagName).toBe('INPUT');
    expect(input.getAttribute('placeholder')).toBe('alice@cardhub.test');
    expect(input.getAttribute('aria-label')).toBeNull();
  });

  it('H5: the error text is the input description, and only while there is an error', () => {
    const view = renderField();
    expect(screen.getByLabelText('Email').getAttribute('aria-describedby')).toBeNull();
    view.rerender(
      <Field label="Email" value="" onInput={() => undefined} error="Enter a valid email" />,
    );
    const input = screen.getByLabelText('Email');
    const describedBy = input.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy as string)?.textContent).toBe('Enter a valid email');
  });

  it('H5: two Fields on one page do not share ids', () => {
    render(
      <>
        <Field label="Email" value="" onInput={() => undefined} />
        <Field label="Password" value="" onInput={() => undefined} />
      </>,
    );
    expect(screen.getByLabelText('Email')).not.toBe(screen.getByLabelText('Password'));
  });

  it('native mini-program: no <label> or <span>, label and error stay Text', () => {
    taro.getEnv.mockReturnValue('WEAPP');
    const view = renderField({ error: 'Enter a valid email' });
    expect(view.container.querySelector('label')).toBeNull();
    expect(screen.getByText('Email').className).toContain('ui-mini-field__label');
    expect(screen.getByText('Enter a valid email')).toBeTruthy();
  });
});
