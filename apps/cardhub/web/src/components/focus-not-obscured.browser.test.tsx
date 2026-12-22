import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import {
  Combobox,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@repo/ui-web';
import '../styles/globals.css';

const labels = {
  empty: 'No results',
  loading: 'Loading',
  error: 'Search failed',
  retry: 'Retry',
  clear: 'Clear',
  resultsCount: (count: number) => count + ' results',
};

function Picker() {
  const [query, setQuery] = useState('');
  return (
    <Combobox
      id="trade-card"
      mode="select"
      value={null}
      onValueChange={() => {}}
      inputValue={query}
      onInputValueChange={setQuery}
      groups={[{ key: 'cards', items: [{ id: 'a', name: 'Alpha' }] }]}
      getKey={(item) => item.id}
      renderItem={(item) => <span>{item.name}</span>}
      getItemText={(item) => item.name}
      status="success"
      labels={labels}
      placeholder="Search cards"
    />
  );
}

function ConditionSelect() {
  return (
    <Select defaultValue="any">
      <SelectTrigger id="condition">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="any">Any</SelectItem>
      </SelectContent>
    </Select>
  );
}

/**
 * Sticky header (h-16) like the site header, a long page, the control under
 * test, then a button after it so Shift+Tab moves focus backwards onto it.
 */
function Page({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header data-testid="sticky-header" className="sticky top-0 z-30 h-16 border-b bg-card" />
      <div className="h-screen" />
      <button type="button">Before</button>
      {children}
      <button type="button">After</button>
      <div className="h-screen" />
    </>
  );
}

async function focusBackwardsFromBelow(control: HTMLElement) {
  // Put the control 30px below the viewport top, as in CH-260 260-9.
  const top = control.getBoundingClientRect().top + window.scrollY;
  window.scrollTo({ top: top - 30, behavior: 'instant' });
  screen.getByRole('button', { name: 'After' }).focus();
  await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
  expect(control).toHaveFocus();
}

function expectClearOfHeader(control: HTMLElement) {
  const header = screen.getByTestId('sticky-header').getBoundingClientRect();
  const rect = control.getBoundingClientRect();
  // Ring: 2px offset + 2px ring.
  expect(rect.top).toBeGreaterThanOrEqual(header.bottom + 4);
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + 1);
  expect(control.contains(hit) || hit === control).toBe(true);
}

afterEach(() => {
  cleanup();
  window.scrollTo(0, 0);
});

describe('focus is not hidden by the sticky header (WCAG 2.4.11)', () => {
  it('scrolls the combobox input below the header when Shift+Tab focuses it', async () => {
    render(
      <Page>
        <Picker />
      </Page>,
    );
    const input = screen.getByRole('combobox');
    await focusBackwardsFromBelow(input);
    expectClearOfHeader(input);
  });

  it('scrolls the select trigger below the header when Shift+Tab focuses it', async () => {
    render(
      <Page>
        <ConditionSelect />
      </Page>,
    );
    const trigger = screen.getByRole('combobox');
    await focusBackwardsFromBelow(trigger);
    expectClearOfHeader(trigger);
  });
});
