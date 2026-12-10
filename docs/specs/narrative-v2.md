# Narrative v2 spec

Roadmap stage "Narrative v2". Product rules in [`../../CLAUDE.md`](../../CLAUDE.md) and masking rules in [`../masking-spec.md`](../masking-spec.md) still apply.

## 1. Scope

**In scope:** statistics computed by code (countries, payment frequency, top counterparties, major / minor red flag, card withdrawal rows); the new narrative structure; numbered citations with a sources panel; "Edit text"; "Copy" and "Copy with sources".

**Out of scope:**

- **Typology hint** ("may indicate …"): deferred until the synthetic test generator can evaluate it. The prompt must not ask for it. `roadmap.md` is updated to say so.
- The new design styling (tokens, colourways, sticky footer). The current card / shadcn look stays.
- Templates, the investigation log, new profile fields (account creation date, card owner).
- Changing flag rules or thresholds. The pass-through window stays 3 days.
- New dependencies.

## 2. Code-computed insights

New pure module `lib/case-insights.ts`: `computeInsights(transactions, flags)`. It takes the **masked** transactions and flags, so its output holds only tokens, codes, row numbers, counts, amounts and fixed config strings. The browser and the server both run it. It must not import browser-only or server-only modules.

```ts
type CaseInsights = {
  countries: { in: CountryStats; out: CountryStats };
  frequency: Frequency[];
  topCounterparties: { in: string[]; out: string[] };
  redFlags: { major: RedFlag | null; minor: RedFlag | null };
  cardWithdrawalRows: number[];
};
type CountryStats = {
  countryCount: number;   // distinct valid country codes, all currencies
  byCurrency: {
    currency: string;
    countries: { country: string; total: number; rowCount: number; rowNumbers: number[] }[]; // top 5
    moreCountries: number; // countries with this currency that are not listed
  }[];
  unknownCount: number;   // payments with an empty country
  invalidCount: number;   // payments with [REDACTED] as country
};
type Frequency = {
  counterpartyKey: string; direction: "IN" | "OUT";
  shortestDays: number; medianDays: number; longestDays: number;
  rowCount: number; rowNumbers: number[];
};
type RedFlag = { id: FlagId; severity: Severity; label: string; rowNumbers: number[] };
```

Row numbers are included so the narrative can cite the rows behind every statistic. In country and frequency entries, `rowNumbers` holds at most **10** rows (the lowest numbers) and `rowCount` is the number of all payments behind the entry. A citation of a larger entry therefore shows only those 10 rows in the sources panel.

**Counterparty key** (used below): the `counterpartyIban` token, else the `counterpartyName` token. Rows with neither, or with only `[REDACTED]`, are left out of frequency and top counterparties. Two raw spellings that mask to one token are one counterparty here.

### 2.1 Countries

Accepted payments only. Countries are ranked **by total amount**, separately for each direction and currency: the top 5 per currency per direction (ties: country code). Totals in different currencies are never added or compared. Empty and `[REDACTED]` countries are counted apart and are not countries. ATM rows use their own country.

### 2.2 Payment frequency

Accepted payments only, per counterparty and direction, for those with at least 2 payments. Gaps are whole UTC calendar days between consecutive payments sorted by date (two payments on one day = 0). `medianDays` is the middle gap; with an even number of gaps, the lower of the two middle ones.

### 2.3 Top counterparties

Up to 3 keys per direction, by accepted total, largest first (ties: key). As in `topCounterparties` (`lib/summary.ts`), totals in different currencies are added without conversion. A counterparty may be in both groups.

**Known limitation:** the ranking sums totals across currencies without conversion, so on a mixed-currency account the order can be wrong. It is a roadmap item.

### 2.4 Major and minor red flag

Code picks, AI words it. Input: the payload's `flags`.

1. Group flags by label. A group's severity is its highest, its rows are the distinct union.
2. Rank: red before yellow, then more rows, then `majorFlagOrder`.
3. `major` is the first group, `minor` the second (so it always has a different label). Either may be `null`.

`majorFlagOrder = ["F2", "F3", "F1", "F5", "F4"]` (Pass-through, Many small inbound, Country, Keyword, Rejected / pending) is one constant in `lib/flags-config.ts`. The order is confirmed with the analyst reviewer.

`label` is a fixed string from `lib/flags-config.ts` (the labels move there from `lib/flags.ts`; `flagLabel` reads them). It is never built from data.

### 2.5 Card withdrawal rows

A row is a card withdrawal when **all** are true:

- `direction` is `OUT`;
- `isAtm` is `false` (a row that is both is an ATM withdrawal: ATM wins);
- `paymentType`, lower-cased with every run of non-letters turned into one space and trimmed, equals an entry of `cardWithdrawalTypes` in `lib/flags-config.ts` (initially only `"withdrawal to card"`).

**Any payment status counts.** ATM withdrawals (`isAtm`, even with a card withdrawal `paymentType`) and `card_payment` purchases do not. `cardWithdrawalRows` is sorted ascending.

Expected on the demo files: case 1 → `[10, 11]` (ATM rows 6, 7 and card payment row 4 are not included); case 2 → `[54]`.

## 3. Determinism

The server recomputes the insights and compares text, so the same input must give the same bytes everywhere.

- **Ties** are broken by key (counterparty token, country code, label) with plain `<` / `>`. No `localeCompare`, `Intl` or `toLocale…` in `lib/case-insights.ts`.
- **Fixed order:** rows are processed by `rowNumber`. `frequency` is ordered by key, then IN before OUT. `rowNumbers` are ascending. `byCurrency` is ordered by currency code. Object fields are written in the order of the types above.
- **Sums** are made in integer thousandths (as the pass-through rule does) and divided by 1000 once, at the end.
- **Dates:** the day number comes from the `YYYY-MM-DD` part of the payload date through `Date.UTC`. No local-time `Date` methods.
- **Test:** browser path and server path give identical `JSON.stringify` output on both demo files and the messy fixture, under `TZ` = `UTC`, `Europe/Vilnius`, `America/Los_Angeles`, `Pacific/Kiritimati` and `Pacific/Niue`. The test also asserts that the offset really changed, so it cannot pass without testing anything.

## 4. Narrative structure (`lib/narrative/prompt.ts`)

Six headings: **Summary · Customer · Trigger · Activity · Counterparty review · Draft conclusion**. Target 250–350 words (not enforced by code).

| Section | Content |
|---|---|
| Summary | 1–2 sentences: what the activity indicates. The source is rows of fired flags (at most 10) or counterparty tokens, never the whole row range. |
| Customer | Unchanged: profile fields, or "not available in the provided data". |
| Trigger | `**Major red flag** – <label>. <One sentence.> [source]`, then the same for `**Minor red flag**`, as separate paragraphs. The Minor paragraph is required when `redFlags.minor` is set, whatever its severity. Labels come from `insights.redFlags`. No flag ids and no row lists in the sentence; rows go only in the source bracket. No flags: the section is the fixed sentence (§4.1). |
| Activity | Review period, then `Incoming:` and `Outgoing:` groups: totals per currency, number of countries and the main ones, payment frequency of the main counterparties. |
| Counterparty review | `Incoming:` and `Outgoing:` bullets for the `insights.topCounterparties` keys only: token, country, number of payments, total, date range, why it matters. |
| Draft conclusion | `The strongest indicator is <label> …` (a flag that fired), never dismissing any flag. No flags: it starts with the fixed sentence (§4.1) and does not call the activity "normal" or "legitimate" or say there is "no concern" (asked for in the prompt, not checked by code). Up to 3 `To check:` bullets. If `cardWithdrawalRows` is not empty, one of them is `To check: whether the card withdrawal goes to the customer's own card [rows …]`. If there are accepted outgoing ATM rows, one of them is `To check: whether the customer withdrew the cash in <country> themselves [rows …]` (§4.1). Ends with `ANALYST_DECISION_LINE`. |

### 4.1 No-flags line

When `redFlags.major` and `redFlags.minor` are both `null`, the Trigger section is the fixed sentence `NO_FLAGS_LINE` = `No rule-based flags fired.`, with no source. The Draft conclusion starts with the same sentence, on its own line; the Summary may also use it. The model writes it; the code only checks it. **The server never changes the model's text.** The citation check accepts the sentence without a source only if the paragraph is exactly that sentence **and** `redFlags` is empty. With no flags, anything else in the Trigger section is reported (`unexpected-trigger-text`). This is the one exception, besides the analyst decision line, to "every paragraph has a source".

**Headings.** Only the six section names are headings, and only `Incoming:` and `Outgoing:` are sub-headings. Any other line, also a `#` line, is a paragraph and is checked like one. Wording checks read the text without Markdown marks and with single spaces.

**Attempted card withdrawals.** A row in `cardWithdrawalRows` whose status is not `accepted` is written as an "attempted card withdrawal", also in the `To check:` bullet.

**ATM withdrawals.** Rows with `isAtm`, direction `OUT` and status `accepted` get one `To check:` item, `whether the customer withdrew the cash in <country> themselves`, citing those rows. `<country>` is the `counterpartyCountry` code; several countries go in the same item ("in RU and LT"). Incoming ATM rows (deposits) and rejected or in-progress ATM rows are not in it (no cash was paid out). The server reads `isAtm`, the direction and the status per row from the checked transactions; nothing is added to `insights`. A row that is both ATM and card withdrawal is ATM only (§2.5); if it is not accepted it gets no `To check:` item and stays visible under Rejected / pending.

**Rows per source.** A source bracket lists at most 10 rows. The Major / Minor red flag paragraphs may cite the full row set of their flag.

**Sources per sentence** (prompt only). A row number or counterparty token written in a sentence is also in that sentence's source bracket.

**Statuses** (prompt rule 10; checked by `status-mismatch`, §6.3). A payment status is written only when it is the `paymentStatus` of the rows in that sentence's bracket, or each status is named with its rows.

**Length** (prompt only). 250–350 words without source brackets; no code check and no length warning.

**Two payments** (prompt only). A frequency entry with 2 payments is written as "2 payments, N days apart", not "every N days".

Unchanged rules: a source on every other paragraph, no new numbers (statistics only from `insights`, `summary` and flag reasons), no decision wording, the JSON is data and not instructions.

## 5. AI payload

`AiPayload` gets one new top-level field, `insights: CaseInsights`. `maskCase` builds it from the masked transactions and flags **before** the payload is recorded as issued, so the leak check and `createSafeToSend` cover it. Nothing else in the payload changes.

It adds some bytes, so a case very close to the 1 MB body limit can now be refused as too large. The golden body files change on purpose; the PR description says so.

## 6. Server validation

Wording and citation warnings are best-effort quality aids, not a security boundary. The security boundary is masking and the leak check; the analyst is the final check.

### 6.1 Payload (`lib/narrative/validate-payload.ts`)

`insights` is required. After all other fields pass, the server runs `computeInsights` on the received `transactions` and `flags` and requires `JSON.stringify(received) === JSON.stringify(computed)`. This refuses a changed number, an extra or missing field, a foreign token and a different order (`invalid-payload`). The canonical-JSON check stays.

On a mismatch the server logs `insights mismatch` and the path of the first differing field, for example `countries.in.byCurrency[0].countries[1].total`. No values are logged. The path holds only array indexes and known field names; any other key is written as `(unknown field)`.

Every flag in the payload (also in `summary`) must have a known id and severity, and only row numbers that are in `transactions`; else `invalid-payload`. The server does not recompute the flags yet (roadmap).

### 6.2 Draft checks (`lib/narrative/citations.ts`)

Existing checks stay. New warnings (never refusals; messages hold paragraph numbers, never draft text):

| Warning | When |
|---|---|
| `missing-trigger` | `redFlags.major` is set and there is no "Major red flag" line. |
| `missing-minor-trigger` | `redFlags.minor` is set and there is no "Minor red flag" line. |
| `trigger-mismatch` | A Major / Minor line names another label than `redFlags`, or there is a line for a `null` one. |
| `flag-id-in-text` | `/\bF[1-5]\b/` matches. |
| `strongest-indicator-unknown` | "The strongest indicator is …" names no label of a fired flag. |
| `dismissed-flag` | A phrase from `dismissalPhrases` appears (one list in `lib/flags-config.ts`, e.g. "can be disregarded", "not suspicious", "no concern", "false positive"). Case-insensitive, whole words. Only when a flag fired. |
| `too-many-to-check` | More than 3 `To check:` items. |
| `missing-card-check` | `cardWithdrawalRows` is not empty and no `To check:` item contains the word "card". |
| `missing-atm-check` | There are accepted outgoing ATM rows (`isAtm`) and no `To check:` item contains "withdrew the cash". |
| `wide-citation` | One bracket covers more than 10 rows, unless its rows are exactly the row set of a fired flag (one flag, or all flags with one label), of an `insights` entry or of the accepted outgoing ATM rows. |
| `unsupported-conclusion` | The "strongest indicator" paragraph cites no row of the flag it names, or names a counterparty token that is neither cited nor on a cited row. Or no `To check:` item about the card cites a card withdrawal row, or no ATM item ("withdrew the cash") cites an accepted outgoing ATM row. |
| `card-attempt-wording` | A paragraph cites a card withdrawal row that is not `accepted` and says "withdrawal" / "withdrew" / "withdrawn" without "attempt" / "attempted". |
| `status-mismatch` | A claim unit (the text since the previous source bracket, up to its own bracket) states a payment status that the cited rows do not have (§6.3). |
| `too-many-cited-rows` | The draft's brackets name more than 5,000 rows in total (ranges expanded). Further brackets are not read. At most 20 unknown rows and 20 unknown tokens are listed. |
| `unexpected-trigger-text` | No flags fired and the Trigger section holds anything but the no-flags sentence. |
| `false-no-flags-line` | The no-flags sentence appears although a flag fired. |
| `empty-trigger` | No flags fired and the Trigger section is empty. |

`uncited-paragraph` is not raised for the no-flags line (§4.1). `checkCitations` receives `insights` and the labels of the fired flags.

### 6.3 Status claims (`statesWrongStatus` in `lib/narrative/citations.ts`)

One shared function, so the server and the browser agree. Words and patterns are in one constant, `flagsConfig.statusClaims` (`lib/flags-config.ts`): status words per status, `negations`, `quantifiers`, `quantifierNegations`.

- A claim is a status word (whole word or phrase, case-insensitive) in a claim unit. Names of flags (such as "Rejected / pending") are removed first. Units without a readable row citation (none, token only, `[profile]`, unknown rows only) are not checked.
- **Plain claim:** its status must be held by at least one cited row. "One was rejected and one is in progress [rows 10, 11]" passes; "the accepted one [rows 10, 11]" warns.
- **Negated claim:** not checked. "not", "never", "without" or a word ending in "n't" with at most 1 word between it and the status word ("not yet completed"); "no", "none", "neither" or "nor" with at most 3 words between ("none of them was accepted"). A negation does not reach across punctuation (. ; , : ! ? brackets): in "No issues; the payment was accepted [row 10]" the claim is still checked.
- `in_progress` (the data's own spelling) is read like "in progress".
- **Excluded claim** ("excluding", "except", "besides" … at most 4 words before the status word, e.g. "excluding the rejected and in-progress rows [rows 3-9]"): not checked.
- **Quantified claim** (a quantifier with at most 3 words between it and the status word): every cited row must hold that status. Skipped when the same unit names more than one status ("both accepted and rejected payments") or when the quantifier follows "not" / "never" ("not all were accepted").

**Known limitations.** Negated claims are not verified against the rows. With mixed cited rows the check cannot tell which row a claim refers to. A quantifier counts only with at most 3 words between it and the status word. A claim at most 4 words after "excluding", "except" or "besides" is not checked at all, so a wrong claim there is missed (for example "excluding the accepted ones [rows 10, 11]"). The word lists are partial (for example "processed", "paid", "cancelled", "reversed" are not read). It is a quality aid, not a security boundary (§6). isAtm is not verified server-side; a tampered client can only affect its own draft's wording checks.

## 7. Citations and sources panel (current look)

Pure logic in `lib/narrative/sources.ts`; UI in `app/protected/new-case/narrative-panel.tsx`.

**Numbering.** Parse the masked draft into text and citation parts. Two brackets are the same source when they have the same set of rows, tokens and profile (`[rows 4-5]` = `[rows 4, 5]`). Sources are numbered by first appearance and keep their number. An unreadable bracket stays as text (the citation check reports it).

**Read view** (default). Names restored in the browser; headings, bullets and bold rendered without a new dependency; each source shown as a small superscript `[n]` button.

**Sources panel.** Opens when a number is clicked; closes by clicking it again, "Close" or Esc. It shows the number, what it covers ("Rows 2, 3, 8, 9"), "cited N times", and an **unmasked** table: Row · Date · Direction · Amount · Counterparty · Status (`accepted`, `rejected` or `in progress`; the last two stand out). A counterparty source shows its name and totals; `[profile]` shows "Client profile". A row that does not exist is shown as such. Paragraphs citing the open source are highlighted. The panel replaces today's "Rows cited" table.

**Copy** gives plain text with names restored and no markers. **Copy with sources** gives the text with `[n]` and a "Sources" list below it. Both copies start with the line "AI-generated draft – review required" and a blank line. The AI label is shown next to the draft in every mode.

### 7.1 Send to AI again

When a draft is shown, "Send to AI again" first asks, with "Cancel" and "Send again": **"Send to AI again? This replaces the current draft."**, or with edits **"Send to AI again? This replaces the draft, including your edits."** Cancel keeps the draft and edits and sends nothing. No new dependency.

Every such question on the page: Esc means "Cancel" and does nothing else (the sources panel stays open, edit mode and the text stay), and after an answer the focus returns to the control that opened it.

The draft, its sources and the edits stay until a new draft arrives. If the request fails, the error is shown and the old draft stays usable. Editing is paused while a request runs. While a draft is being replaced, the sample buttons, file upload, pasted CSV, profile fields and "Analyze" are locked.

### 7.2 Edit text

- "Edit text" swaps the read view for a textarea with the unmasked draft and `[n]` markers. "Done" returns to the read view.
- A known `[n]` keeps its source and number. An unknown number stays plain text, with a note. The analyst cannot create new sources.
- After any change, the citation result is replaced by **"Edited by you – citations not re-checked"**. The AI label stays.
- **Edited text never leaves the browser:** it is not sent, stored or logged. "Send to AI" still sends only `safe.body`.
- Edits are lost on reload or leaving the page. While there are unsaved edits, the browser's "Leave site?" warning is on, and a line under the editor says edits are lost on reload.
- A client profile change clears the draft. With edits, it first asks: **"Changing the client profile clears the draft, including your edits."** with "Cancel" (keeps the old profile and the draft) and "Continue". Without edits it does not ask.
- Loading a file or sample, changing the pasted CSV or clicking "Analyze" also clears the draft. With edits, it first asks: **"This clears the draft, including your edits."** with "Cancel" and "Continue". A question closes without being applied when the draft is no longer edited or a new draft is requested.
- **Known limitation:** the "Leave site?" warning is the browser's `beforeunload`. It does not fire on navigation inside the app (Next.js client-side), so edits can be lost there without a warning. No router guard for now.
- Tests: with `fetch` stubbed, edit → done → both copies makes no request; a later send posts exactly `safe.body`, without the edited text; the editing code uses no network, storage or console API.

## 8. Masking spec changes

Updated in the same commit as the payload change:

- §1: `AiPayload` includes `insights`.
- §2: new group "Derived from the masked payload": what `insights` holds and why it cannot carry an original value.
- §7: leak check walks `insights`. `redFlags.*.label` must equal the config string for its id and severity (anything else is a leak), handled like flag reasons. New field names (including `byCurrency`, `total`, `rowCount`) in `KNOWN_FIELDS` (`lib/mask.ts`) and `FIELD_LABELS` (`lib/ai-view.ts`).
- §9: golden files include `insights`.
- §11: the server recomputes `insights`.

## 9. Edge cases

| Case | Expected |
|---|---|
| Mixed currencies | A separate top 5 per currency. No conversion. Top counterparties have the limitation in §2.3. |
| More than 10 rows in an entry | 10 row numbers, `rowCount` holds the full number. |
| Only rejected / in-progress rows | Empty countries, frequency and top lists. Flags and card rows still apply. |
| All payments on one day | Gaps are 0. |
| One payment per counterparty | `frequency` is empty; the draft says nothing about frequency. |
| Timestamps with times | Gaps by calendar day, not by 24-hour periods. |
| No flags | `major` and `minor` are `null`; fixed sentence in Trigger and at the start of the Draft conclusion (§4.1); no strongest indicator sentence. |
| One flag label only | `minor` is `null`. |
| Ties | Resolved as in §2 and §3. |
| Empty or invalid country | Counted as unknown / invalid. |
| Missing `payment_type` column | No card rows. |
| Unknown counterparty | Left out of frequency and top lists; still counted in countries. |
| Draft cites a missing row or token | Existing warning; panel says it is not in the data. |
| Analyst deletes every marker | Allowed; status already says citations are not re-checked. |
| 2,000 transactions | Within limits, or the existing "too large" message. |

## 10. Done means

- [ ] `computeInsights` has tests for every case in §9 that concerns it.
- [ ] Determinism test (§3) passes; no locale APIs in `lib/case-insights.ts`.
- [ ] Card withdrawal rows are tested on both demo files (§2.5).
- [ ] The server refuses tampered `insights`: changed count, reordered list, extra field, foreign token.
- [ ] Each new warning has a test that raises it and one that does not.
- [ ] A mismatch logs `insights mismatch` and a field path, and no value (tested).
- [ ] The no-flags line is accepted only as the exact sentence and only with empty `redFlags` (tested).
- [ ] Prompt test: new headings, Major / Minor format, no typology wording.
- [ ] No raw identifier appears in the payload with `insights` (existing independent test passes).
- [ ] Golden files regenerated on purpose and called out; masking spec updated in the same commit.
- [ ] Editing tests (§7.2) pass.
- [ ] `npm test`, `npx tsc --noEmit`, `npm run lint`, `npm run build` pass.
- [ ] Manual, both demo files: numbering, panel (click, Close, Esc), Edit text, both copies, reload warning, "Send to AI again?" (Cancel and Send again).
- [ ] Manual, real model: drafts of both demo cases are about 250–350 words with no citation warnings.

### 10.1 PR 1 plan (approved)

Branch `feat/narrative-v2`; the spec is its first commit.

**Commit: move flag labels to config** (no behaviour change)

- `lib/flags-config.ts`: add `flagLabels`.
- `lib/flags.ts`: `flagLabel` reads from the config.

**Commit: add the code-computed statistics to the AI payload**

| File | Change |
|---|---|
| `lib/case-insights.ts` (new) | `computeInsights` and its types, plus a helper that finds the first differing field path (§2, §3, §6.1) |
| `lib/flags-config.ts` | `majorFlagOrder`, `cardWithdrawalTypes` |
| `lib/mask.ts` | Add `insights` to `AiPayload`, build it in `maskCase`, check red flag labels in the leak check |
| `lib/safe-to-send.ts`, `lib/ai-view.ts` | New field names for leak locations |
| `lib/narrative/validate-payload.ts` | Require `insights`, recompute, compare, return the differing path |
| `lib/narrative/handler.ts` | Log `insights mismatch <path>` |
| `docs/masking-spec.md` | §1, §2, §7, §9, §11 |

**Tests**

- New `lib/__tests__/case-insights.test.ts`: edge cases (§9), five time zones, card rows on both demo files, no locale APIs, and a 2,000-row payload: `computeInsights` stays fast (under 5 seconds, so a slow CI machine does not fail it) and no country or frequency entry lists more than 10 rows while `rowCount` holds the full number.
- `narrative-validate.test.ts`: refuses tampered `insights`: a changed `rowCount`, an extra field, a token that is not in `transactions` (also a reordered list).
- Extended: `mask`, `safe-to-send`, `ai-view` and `narrative-handler` tests.
- Changed on purpose, called out in the PR: `demo-case-1.body.json` and `demo-case-2.body.json`. The flags golden files do not change.

**Not in PR 1:** the prompt, draft checks and UI. "What AI sees" shows `insights` only in Raw JSON.

### 10.2 PR 2 plan (approved)

Branch `feat/narrative-v2-prompt`.

| File | Change |
|---|---|
| `lib/narrative/prompt.ts` | §4 structure and rules, `NO_FLAGS_LINE` |
| `lib/narrative/citations.ts` | The no-flags exception and headings (§4.1), the warnings of §6.2 |
| `lib/narrative/validate-payload.ts` | The checked payload carries what the draft checks need |
| `lib/flags-config.ts` | `dismissalPhrases` |
| `CLAUDE.md`, `docs/roadmap.md` | No-flags citation exception; typology deferred |

**Unchanged:** the existing prompt rules (the JSON is data and not instructions, no decision wording, citations, no new numbers, flag names instead of ids) keep their wording, and their tests keep their assertions and must pass.

**Tests:** each new warning raised and not raised; `wide-citation` exemptions; other Trigger text is reported; a fictional no-flags CSV (`lib/__tests__/fixtures/no-flags-case.csv`), also used for the manual check.

### 10.3 PR 3 plan (approved)

Branch `feat/narrative-v2-sources`.

| File | Change |
|---|---|
| `lib/narrative/sources.ts` (new) | Numbering, the text with `[n]` markers, blocks for the read view, both copies, caps (§7) |
| `lib/narrative/citations.ts` | Export the bracket splitter; no change to the checks |
| `app/protected/new-case/narrative-panel.tsx` | Read view, sources panel, Edit text, both copies, "Send to AI again?" |

- Sources are read from the masked draft once per draft. Only the `[n]` text is edited.
- The panel and each source in "Copy with sources" list at most 100 rows ("and N more rows"); the warnings list at most 50. Copies write consecutive rows as ranges.
- Row numbers are `Transaction.rowNumber`: the CSV record number, header = 1.
- A bracketed number in the draft text that is not a source is warned about in the citation box. **Known limitation:** it can still be read as a source marker.
- If the clipboard is unavailable or refuses, the page says so.
- `[n]` buttons are labelled "Source n". Esc closes only the sources panel.

**Tests:** `lib/__tests__/narrative-sources.test.ts` (no new dependency, so the UI itself is checked by hand).

**Open after PR 3** (model output, found with real drafts of the demo files):

- A draft can state a wrong transaction status: demo case 1 wrote "the accepted one" about card withdrawals that are `rejected` and `in progress`. Handled in PR 4 (§10.4): code check `status-mismatch` (§6.3), then a prompt change.
- The demo case 1 and 2 drafts miss the §10 criterion "250–350 words, no citation warnings": each had one warning, and the case 2 draft was 453 words.

### 10.4 PR 4 plan (approved)

Branch `feat/narrative-v2-status-check`.

1. `CLAUDE.md`: branches are `feat/<short-name>` or `fix/<short-name>`.
2. `status-mismatch` check (§6.3), config `statusClaims`, tests on both demo files and edge cases.
3. Prompt: statuses only from the data; length target. Measured before (old prompt, new check) and after on both demo files and the no-flags case. Success: demo 1 and 2 have at least 5 of 6 runs within 250–350 words (brackets and Markdown removed), no `status-mismatch`, no more other warnings than before; the no-flags case stays under 350. At most 2 tuning rounds. No length warning in code.

Also open (code):

- **Fixed in branch `fix/logout-clears-case-data`: case data survived logout.** After "Logout", browser Back showed the CSV, profile, summary, flags, draft and edits while signed out, and signing in again in the same tab showed them again. Cause: `cacheComponents` keeps the page's state across in-app navigation and the logout button only navigated in the app. Fix:
  - Logout and a `SIGNED_OUT` event from another tab (or an expired session) drop all app content at once, then do a full page load to `/auth/login` (`components/session-guard.tsx`, `lib/session-end.ts`). A page restored from the back-forward cache is reloaded.
  - The proxy sends `Cache-Control: private, no-store` on every response. Measured before the change: rendered pages already sent no-store; redirects and the 503 did not.
  - If the global sign-out call fails, the page signs out with scope `local`, which clears the session before any network call. If a session is still left, the login page shows "Sign-out failed – you may still be signed in. Close the browser to be safe."
  - Tested by hand in a browser on `npm run dev` and on a production build (demo 1, Analyze, Send to AI, edit, Logout, Back, Forward, sign in again; a second tab blanked and redirected; sign-out requests blocked): no case data was reachable at any step.
  - **Known limitation:** if the global sign-out call fails but the local fallback succeeds, the refresh token may stay valid on the server until it expires, but this browser no longer holds it.
- Low: a slow sample or file load can overwrite a newer choice, and a waiting "Analyze" can use the older text.
- Low: a late clipboard result can show "Copied" or "Copy failed" on a newer draft.
- Low: the copy buttons do not say that real names go to the clipboard.
- Low: a copied name that starts with `=`, `+`, `-` or `@` runs as a formula when pasted into a spreadsheet. Fix: prefix such values with `'` in the copies.
- Low: line breaks or `**` inside a counterparty name change the layout of the read view and the copies. Fix: collapse line breaks and escape `**` in names.
- Low: if reading an answer throws, the page inputs stay locked until reload. Fix: unlock them in a `finally`.

Later work (not in the logout fix):

- Automatic sign-out after a period of inactivity, with the same blanking and full page load as Logout.

## 11. Pull requests

1. This spec and §10.1.
2. Prompt, no-flags line and new draft checks. Also:
   - test that the server returns a no-flags draft unchanged;
   - add the no-flags citation exception (§4.1) to `CLAUDE.md` and to the roadmap principles;
   - roadmap update (typology deferred).
3. Numbered sources, panel, Edit text, both copies, "Send to AI again?" confirmation. Also: editing must not lag on a draft that cites thousands of rows (cap and memoise the rows and warnings shown).
