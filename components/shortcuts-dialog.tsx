"use client";

import { useEffect, useState } from "react";
import { Dialog } from "radix-ui";

const OPEN_EVENT = "dupin:open-shortcuts";

/** Opens the shortcuts list from anywhere (the user menu uses it). */
export function openShortcuts() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

/** The keys Dupin answers to. Keep in step with hooks/use-shortcuts.ts. */
export const SHORTCUTS: { keys: string; does: string }[] = [
  { keys: "[ and ]", does: "Previous and next stage" },
  { keys: "J and K", does: "Next and previous flag or row" },
  { keys: "Enter", does: "Show or hide reasons" },
  { keys: "G then T", does: "Go to Transactions" },
  { keys: "C, on Narrative", does: "Copy the draft, with names restored" },
  { keys: "Esc", does: "Close a menu, panel or dialog" },
  { keys: "?", does: "This list" },
];

/** True when a key press belongs to a text field, so shortcuts must ignore it. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName);
}

/**
 * The keyboard shortcuts dialog. Mounted once in the app shell. Opens with "?" or from the user menu;
 * Radix keeps focus inside, closes on Esc and returns focus to where it was.
 */
export function ShortcutsDialog() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const show = () => setOpen(true);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "?" && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e.target)) {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener(OPEN_EVENT, show);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(OPEN_EVENT, show);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30" />
        <Dialog.Content className="fixed left-1/2 top-[140px] z-50 w-[min(460px,calc(100vw-32px))] -translate-x-1/2 rounded-menu border border-input bg-popover p-6 text-popover-foreground shadow-xl">
          <div className="mb-3 flex items-baseline">
            <Dialog.Title className="text-base font-semibold">Keyboard shortcuts</Dialog.Title>
            <Dialog.Close className="ml-auto text-[13px] text-link underline underline-offset-[3px]">Close</Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">Keys that work anywhere in a case, except while typing in a field.</Dialog.Description>
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr>
                <th className="border-b border-input px-3 py-2 text-left text-xs font-semibold text-muted-foreground">Keys</th>
                <th className="border-b border-input px-3 py-2 text-left text-xs font-semibold text-muted-foreground">Does</th>
              </tr>
            </thead>
            <tbody>
              {SHORTCUTS.map((s) => (
                <tr key={s.keys}>
                  <td className="data border-b px-3 py-2">{s.keys}</td>
                  <td className="border-b px-3 py-2">{s.does}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
