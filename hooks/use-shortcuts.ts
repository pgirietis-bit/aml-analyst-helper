"use client";

import { useEffect, useRef } from "react";
import { isTyping } from "@/components/shortcuts-dialog";

export type ShortcutHandlers = {
  prevStage?: () => void;
  nextStage?: () => void;
  nextRow?: () => void;
  prevRow?: () => void;
  /** Enter: only when focus is on the page or on a row, never on a button or link (Enter clicks those). */
  toggleReasons?: () => void;
  goTransactions?: () => void;
  /** C: copy the draft. Pass it only on the Narrative stage, and only when a draft exists. */
  copyDraft?: () => void;
};

/**
 * Case-wide keyboard shortcuts (the list is in components/shortcuts-dialog.tsx; "?" is handled there).
 * Ignored while typing in a field and whenever a modifier key is held. Esc is left to each menu,
 * panel and dialog, which close themselves.
 */
export function useShortcuts(handlers: ShortcutHandlers, enabled = true) {
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  useEffect(() => {
    if (!enabled) return;
    let gAt = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      const h = latest.current;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (key === "t" && gAt && Date.now() - gAt < 1200) {
        gAt = 0;
        h.goTransactions?.();
        e.preventDefault();
        return;
      }
      gAt = key === "g" ? Date.now() : 0;
      const run = (fn?: () => void) => {
        if (!fn) return;
        fn();
        e.preventDefault();
      };
      if (key === "[") run(h.prevStage);
      else if (key === "]") run(h.nextStage);
      else if (key === "j") run(h.nextRow);
      else if (key === "k") run(h.prevRow);
      else if (key === "c") run(h.copyDraft);
      else if (key === "Enter") {
        const t = e.target as HTMLElement | null;
        const onRow = !t || t === document.body || t.closest("[data-shortcut-row]") != null;
        if (onRow && !t?.closest("button, a")) run(h.toggleReasons);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}
