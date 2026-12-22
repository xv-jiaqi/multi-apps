import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../styles/globals.css';

vi.mock('../lib/trpc', () => ({ clearActiveQueryClient: vi.fn(), trpc: {} }));

import { SelectField } from '../pages/trade-publish';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

afterEach(() => cleanup());

describe('SelectField error state accessibility', () => {
  it('marks the trigger invalid, describes the error, and has no axe violations', async () => {
    render(
      <main>
        <SelectField
          label="货币"
          value="CNY"
          onValueChange={() => {}}
          options={[{ value: 'CNY', label: 'CNY' }]}
          invalid
          error="请选择货币"
          errorId="trade-currency-error"
        />
      </main>,
    );
    const trigger = screen.getByRole('combobox', { name: '货币' });
    expect(trigger).toHaveAttribute('aria-invalid', 'true');
    expect(trigger).toHaveAccessibleDescription('请选择货币');
    const closed = await axe.run(document.body, { runOnly: TAGS });
    expect(closed.violations.map((v) => v.id)).toEqual([]);

    trigger.focus();
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => screen.queryByRole('listbox')).toBeTruthy();
    const open = await axe.run(document.body, { runOnly: TAGS });
    expect(open.violations.map((v) => v.id)).toEqual([]);
  });
});
