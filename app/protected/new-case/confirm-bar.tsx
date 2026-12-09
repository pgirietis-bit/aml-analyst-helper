"use client";

// An inline "are you sure" question with Cancel and a confirm button. Esc means Cancel. After an
// answer, focus goes back to the control that opened the question.

import { useEffect, useRef } from "react";
import { flushSync } from "react-dom";

import { Button } from "@/components/ui/button";

/** The open questions, newest last: Esc answers only the newest. */
const openQuestions: symbol[] = [];

export function ConfirmBar({
  id,
  question,
  confirmLabel,
  confirmDisabled = false,
  openerId,
  onCancel,
  onConfirm,
  className = "",
}: {
  id: string;
  question: string;
  confirmLabel: string;
  confirmDisabled?: boolean;
  /** The element id of the control that opened the question. */
  openerId: string;
  onCancel: () => void;
  onConfirm: () => void;
  className?: string;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  function answer(apply: () => void) {
    // Render the answer first: the opener is locked while the question is open.
    flushSync(apply);
    document.getElementById(openerId)?.focus();
  }

  const cancel = useRef(() => {});
  useEffect(() => {
    cancel.current = () => answer(onCancel);
  });

  useEffect(() => {
    // After the current task: a closing dropdown moves focus itself, and would take it from Cancel.
    const timer = setTimeout(() => cancelRef.current?.focus());
    const self = Symbol();
    openQuestions.push(self);
    // Capture phase, and the event stops here: Esc must not also reach the sources panel.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || openQuestions.at(-1) !== self) return;
      e.preventDefault();
      e.stopPropagation();
      cancel.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      clearTimeout(timer);
      openQuestions.splice(openQuestions.indexOf(self), 1);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);

  return (
    <div role="alertdialog" aria-labelledby={id} className={`flex flex-wrap items-center gap-3 rounded-md border p-3 ${className}`}>
      <p id={id} className="text-sm font-medium">
        {question}
      </p>
      <Button ref={cancelRef} variant="outline" size="sm" onClick={() => answer(onCancel)}>
        Cancel
      </Button>
      <Button size="sm" disabled={confirmDisabled} onClick={() => answer(onConfirm)}>
        {confirmLabel}
      </Button>
    </div>
  );
}
