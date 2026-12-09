import { describe, expect, it } from "vitest";
import {
  draftEditedChanged,
  dropChange,
  finishSend,
  freshState,
  holdChange,
  isResending,
  noGuard,
  startSend,
  toOutcome,
  type PanelState,
} from "../narrative/panel-state";

const VIEW = { id: 1 };
const unmask = (text: string) => text;
const answer = (draft: string) => toOutcome({ ok: true, draft, warnings: [], model: "m/m" }, unmask);

/** A panel with an edited draft, ready to send again. */
function withEditedDraft(): PanelState<typeof VIEW> {
  const first = finishSend(startSend(freshState(VIEW)), VIEW, answer("Old [rows 2]."));
  return { ...first, reviewed: true, confirming: true, done: { ...first.done!, text: "My edit [1].", edited: true } };
}

describe("narrative panel state", () => {
  it("keeps the draft, sources and edits while a new draft is requested", () => {
    const before = withEditedDraft();
    const sending = startSend(before);
    expect(sending).toMatchObject({ sending: true, confirming: false, error: null });
    expect(sending.done).toBe(before.done);
  });

  it("keeps them when the request fails, and shows the error", () => {
    const before = withEditedDraft();
    const failed = finishSend(startSend(before), VIEW, toOutcome({ ok: false, message: "No answer." }, unmask));
    expect(failed).toMatchObject({ sending: false, error: "No answer.", reviewed: true });
    expect(failed.done).toBe(before.done);
    // The next attempt clears the error and still keeps the draft.
    expect(startSend(failed)).toMatchObject({ error: null, done: before.done });
  });

  it("replaces the draft only when a new one arrives", () => {
    const next = finishSend(startSend(withEditedDraft()), VIEW, answer("New [rows 3]."));
    expect(next.sending).toBe(false);
    expect(next.done).toMatchObject({ text: "New [1].", edited: false, openSource: null });
    expect(next.done!.draft.sources[0].rows).toEqual([3]);
  });

  it("counts as resending only while a draft is on screen, until success or failure", () => {
    expect(isResending(startSend(freshState(VIEW)))).toBe(false);
    const resending = startSend(withEditedDraft());
    expect(isResending(resending)).toBe(true);
    expect(isResending(finishSend(resending, VIEW, answer("New [rows 3].")))).toBe(false);
    expect(isResending(finishSend(resending, VIEW, toOutcome({ ok: false, message: "No answer." }, unmask)))).toBe(false);
  });

  it("drops an answer that belongs to older data", () => {
    const other = freshState({ id: 2 });
    expect(finishSend(other, VIEW, answer("Late [rows 2]."))).toBe(other);
  });
});

describe("a change that would clear an edited draft", () => {
  const edited = draftEditedChanged<string>(noGuard, true);

  it("waits only when the draft has edits", () => {
    expect(holdChange<string>(noGuard, "profile").pending).toBeNull();
    expect(holdChange(edited, "profile").pending).toBe("profile");
  });

  it("is forgotten once the draft is no longer edited, and does not come back", () => {
    const replaced = draftEditedChanged(holdChange(edited, "stale"), false);
    expect(replaced.pending).toBeNull();
    expect(draftEditedChanged(replaced, true).pending).toBeNull();
  });

  it("is dropped on an answer or a new request, and the edits stay guarded", () => {
    expect(dropChange(holdChange(edited, "profile"))).toEqual({ edited: true, pending: null });
  });
});
