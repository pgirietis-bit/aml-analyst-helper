// What the narrative panel holds while sending. Pure: nothing here sends, stores or logs.

import type { NarrativeResult } from "../send-narrative";
import type { CitationWarning } from "./citations";
import { buildSources, type DraftSources } from "./sources";

export type Done = {
  draft: DraftSources;
  /** The draft with "[n]" markers, as the analyst has it now. */
  text: string;
  editing: boolean;
  edited: boolean;
  warnings: CitationWarning[];
  model: string;
  openSource: number | null;
  copy: "idle" | "copied" | "failed";
};

/** `V` is the masked view the draft belongs to. `confirming`: "Send to AI again?" is on screen. */
export type PanelState<V> = {
  view: V;
  reviewed: boolean;
  done: Done | null;
  sending: boolean;
  error: string | null;
  confirming: boolean;
};

export const freshState = <V>(view: V): PanelState<V> => ({
  view,
  reviewed: false,
  done: null,
  sending: false,
  error: null,
  confirming: false,
});

export type Outcome = { done: Done } | { error: string };

/** Reads the answer once: the sources are not built again on later renders or keystrokes. */
export function toOutcome(result: NarrativeResult, unmask: (text: string) => string): Outcome {
  if (!result.ok) return { error: result.message };
  const draft = buildSources(result.draft, unmask);
  return {
    done: {
      draft,
      text: draft.markedText,
      editing: false,
      edited: false,
      warnings: result.warnings,
      model: result.model,
      openSource: null,
      copy: "idle",
    },
  };
}

/** A new draft is being written while one is on screen: the page locks its inputs. */
export const isResending = <V>(s: PanelState<V>): boolean => s.sending && s.done !== null;

/** The draft on screen stays while the new one is written. */
export const startSend = <V>(s: PanelState<V>): PanelState<V> => ({ ...s, sending: true, error: null, confirming: false });

/** Only a successful answer replaces the draft; a failure keeps it, with its sources and edits. */
export function finishSend<V>(s: PanelState<V>, sentView: V, outcome: Outcome): PanelState<V> {
  // The data changed while the request was running: drop the answer.
  if (s.view !== sentView) return s;
  return "done" in outcome ? { ...s, sending: false, done: outcome.done } : { ...s, sending: false, error: outcome.error };
}

/** A change on the page that would clear an edited draft, waiting for the analyst's answer. */
export type DraftGuard<C> = { edited: boolean; pending: C | null };

export const noGuard: DraftGuard<never> = { edited: false, pending: null };

/** Without edits there is nothing to ask about: a waiting change is dropped, not kept for later. */
export const draftEditedChanged = <C>(g: DraftGuard<C>, edited: boolean): DraftGuard<C> => ({
  edited,
  pending: edited ? g.pending : null,
});

/** Holds the change when the draft has edits; otherwise the caller applies it now. */
export const holdChange = <C>(g: DraftGuard<C>, change: C): DraftGuard<C> => (g.edited ? { ...g, pending: change } : g);

/** The question is answered, or no longer applies (a new draft was requested). */
export const dropChange = <C>(g: DraftGuard<C>): DraftGuard<C> => ({ ...g, pending: null });
