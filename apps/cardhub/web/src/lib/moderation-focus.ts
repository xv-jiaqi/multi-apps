import { useLayoutEffect, useRef } from 'react';

const FOCUS_FALLBACK_ATTR = 'data-moderation-focus';

/**
 * CH-261 7-3: when admin moderation controls disappear (for example a refresh
 * shows the admin is banned) while focus is on one of them or inside their
 * confirmation, the removed element drops focus to <body>. Move it to the
 * fallback of the item that held it: the comment, reply or post container, the
 * topic heading, or the trade card title link.
 *
 * The focused moderation element records its fallback id while it has focus,
 * so the fallback is known after the element is gone. `version` changes
 * whenever the controls may have disappeared.
 */
export function useModerationFocusFallback(version: unknown): void {
  const pending = useRef<{ id: string; element: Element } | null>(null);

  useLayoutEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const holder = target.closest(`[${FOCUS_FALLBACK_ATTR}]`);
      const id = holder?.getAttribute(FOCUS_FALLBACK_ATTR);
      pending.current = holder && id ? { id, element: target } : null;
    };
    const onFocusOut = (event: FocusEvent) => {
      // Focus moved to another element on purpose; only a removal leaves it unset.
      if (event.relatedTarget !== null) pending.current = null;
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, []);

  useLayoutEffect(() => {
    const lost = pending.current;
    if (lost === null || lost.element.isConnected) return;
    const id = lost.id;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    pending.current = null;
    const fallback = document.getElementById(id);
    if (!fallback) return;
    if (fallback.hasAttribute('data-moderation-focus-within')) {
      const first = fallback.querySelector<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      (first ?? fallback).focus();
      return;
    }
    fallback.focus();
  }, [version]);
}
