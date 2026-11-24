# Masking spec

This document describes the masking rules **exactly as the code implements them** today
(`lib/mask.ts`, `lib/mask-config.ts`, `lib/ai-view.ts`, `lib/safe-to-send.ts`, `lib/country-codes.ts`, `lib/parse-csv.ts`, `lib/types.ts` (`ClientProfile`),
`app/protected/new-case/masked-view.tsx`). Every rule lists a one-line reason and the test that
covers it. Test references use `file › describe › it`; all test files are in `lib/__tests__/`.

Any change to masking must update this spec and the tests in the same commit.

## 1. Where masking runs

| Rule | Reason | Test |
|---|---|---|
| Masking, the leak check and the token map run only in the browser (`buildAiView`, called from the "What AI sees" tab). Nothing in `lib/mask.ts` or `lib/ai-view.ts` sends, stores or logs data. `lib/mask.ts`, `lib/mask-config.ts` and `lib/ai-view.ts` start with `import "client-only"`, so importing them from server code (a Server Component, Server Action or route handler) fails the build. | Raw data and the token map must never leave the browser; masking on a server would mean uploading the raw CSV first. | Enforced by the build (`npm run build`); not testable as a unit. |
| The token map (`token -> original value`) is returned by `maskCase` only to `buildAiView`, which never returns it. | The map is the key to unmask, so it must stay in memory. | `ai-view.test.ts › buildAiView › returns a clean, deep-frozen payload when the leak check passes` |
| `TokenMap` is a class that keeps its values in a private field (`get`, `has`, `set`, `entries`, `size`). `JSON.stringify` of it, directly or nested in any object or array, throws the fixed message "TokenMap must never be serialized or sent" (`toJSON`). `String(map)`, template literals, `inspect`, spread, `Object.assign`, `Object.keys` and `Object.entries` show no value (`[TokenMap: n entries]` or nothing). | The map can never be serialized or sent by accident, and the error message holds no data. | `mask.test.ts › TokenMap is never serialized` (both tests) |
| `SafeToSend<T>` (`lib/safe-to-send.ts`, browser only) is the only type a send function may accept. It is created only by `createSafeToSend(payload, tokenMap)`, which accepts only an `AiPayload` and runs the plain-data check (§7) and `checkLeaks` on the payload, then deep-freezes it and builds `body` (its JSON text). The result is `ok`, `leaks` (count and sanitised locations) or `error` (error type only); it never throws and never returns a value. A runtime brand (`isSafeToSend`, `assertSafeToSend`) rejects any object not made by that function, also a copy or an object of the same shape. The send call must send `safe.body` as it is and never re-stringify `payload`. | "Checked" and "sent" must be the same bytes, and nothing unchecked can reach a send function, in types or at runtime. | `safe-to-send.test.ts › createSafeToSend` (all tests) |
| `AiPayload` (`lib/mask.ts`) is the one type that is sent: `profile` (`MaskedProfile`), `summary`, `flags` (`MaskedFlag[]`) and `transactions` (with their `rowNumber`s). `maskCase` is the only function that builds it, and it only becomes sendable through `createSafeToSend`. | One payload shape; nothing else can be sent. | `safe-to-send.test.ts › the payload of both demo cases` (all tests); `mask.test.ts › explicit payload fields` |
| The payload is built field by field from explicit `Masked*` types. A field added to `Transaction` or `Summary` is not sent unless it is added to `maskCase`. | New fields must not leak by default. | `mask.test.ts › explicit payload fields › drops fields that are not in the masked types` |

## 2. Fields

### Kept as they are

| Field | Reason | Test |
|---|---|---|
| `rowNumber`, `direction`, `amount`, `paymentStatus`, `isAtm` | Not identifying and needed for the analysis. | `mask.test.ts › demo files › keeps amounts, dates, countries, directions, statuses, payment types, row numbers and flags` |
| Counts and totals in the summary | Same reason. | Same test. |
| **Dates** (`date`, summary `firstDate` and `lastDate`) are strings, never `Date` objects or locale formats: `YYYY-MM-DDTHH:mm` (UTC, as parsed) when the source has a time, `YYYY-MM-DD` when the time is 00:00. Seconds are dropped. The tab shows the same strings. An invalid date makes masking fail (`error` state). | One strict format that the leak check can verify and that reads the same in the payload, the body and the tab. | `safe-to-send.test.ts › the payload of both demo cases › writes every date as YYYY-MM-DD or YYYY-MM-DDTHH:mm`; `› keeps the time of day when the source has one, and drops 00:00` |
| **Profile** (`MaskedProfile`, the client profile the analyst types): `riskLevel` is kept only if it is `low`, `medium`, `high` or empty, otherwise `[REDACTED]`. `country` is trimmed and upper-cased, and kept only if it is an ISO 3166-1 alpha-2 code (plus `XK`) or empty, otherwise `[REDACTED]`. `businessActivity` is free text and is masked exactly like a payment description (§5), after all rows are registered, so the same name or IBAN gets the same token as in the rows. There is no account holder name field anywhere: a name typed into `businessActivity` is masked as free text. The tab shows the masked profile. | The profile is typed by the analyst and can hold names and IBANs. | `safe-to-send.test.ts › the masked profile` (all tests) |
| Flag `id`, `severity`, `rowNumbers` | Not identifying. | `mask.test.ts › explicit payload fields › keeps flag reasons, limits keywords to AML keywords and masks flag keys` |
| Flag `reason` with its `reasonTemplate` and `reasonParams` | Each reason is rendered (`renderReason` in `lib/flags.ts`) from one of five templates (`country-risk`, `pass-through`, `many-small-inbound`, `not-accepted`, `keyword`) and parameters that can only be finite amounts, whole percentages, counts and row numbers within the input limit (a row number at most `MAX_INPUT_ROWS + 1`, a count and a list of rows at most `MAX_INPUT_ROWS`), ISO currency and country codes, fixed words and configured keywords. `maskCase` copies the template id and only the template's parameter names. The leak check verifies each reason (§7), so a larger row number or count is a `REASON` leak and its digits are counted. | `flags.test.ts › reason templates` (all tests); `mask.test.ts › findLeaks / checkLeaks › flag reasons › reports a rendered reason whose row numbers exceed the input limit`; guard: `mask.test.ts › flag reasons (guard) › never contain a counterparty name, for every flag type` |
| Flag `keywords`, but only values from the configured AML keyword list | Keywords come from descriptions; only the configured words are safe. | `mask.test.ts › explicit payload fields › keeps flag reasons, limits keywords to AML keywords and masks flag keys` |
| `"(unknown, row N)"` counterparty keys, but only the exact values `lib/flags.ts` generated, and only as a counterparty key or summary name | They contain only a row number. Any other value with that shape is masked. | `mask.test.ts › "(unknown, row N)" › is kept only where lib/flags.ts generated it` |

### Validated codes

| Field | Rule | Reason | Test |
|---|---|---|---|
| `currency` (transactions and totals keys) | Kept if it is a known currency code or empty, otherwise `[REDACTED]`. Totals of redacted currencies are added together, never dropped. CSV rows with an invalid currency are already skipped by the parser. | A free-text cell could hold a name. | `mask.test.ts › currency never leaks` (all three tests) |
| `counterpartyCountry` / summary `country` | Kept if it is an ISO 3166-1 alpha-2 code (plus `XK`) or empty, otherwise `[REDACTED]`. | A free-text cell could hold a name or an address. | `mask.test.ts › invalid country codes › are [REDACTED] in the payload, in transactions and in the summary`; `mask.test.ts › explicit payload fields › redacts currency and country values that are not codes` |

### Turned into tokens (column values)

| Field | Rule | Reason | Test |
|---|---|---|---|
| `counterpartyName`, summary `name` | Becomes the name's token (see §4). Empty or `-` stays as it is. | Names identify people and companies. | `mask.test.ts › demo files › <file>: no name, IBAN or ATM ID survives masking`; `mask.test.ts › tokens › leaves empty names and the unknown-counterparty placeholder alone` |
| `counterpartyIban` | `IBAN_n` when it has an IBAN shape, otherwise `ACCOUNT_n`. Empty or `-` becomes `null`. | Account numbers identify accounts. | `mask.test.ts › tokens › uses ATM for ATM IDs, IBAN for IBANs and ACCOUNT for other account numbers` |
| Counterparty `key` and flag `counterpartyKey` | The IBAN or name token. Unknown values become `[REDACTED]`. | The key is an IBAN or a lower-case name. | `mask.test.ts › demo files › masks counterparty names and keys in the summary` |

### Masked as free text (§3)

`paymentDesc`, `paymentType` and summary `paymentTypes`.
Test: `mask.test.ts › payment_desc (allow-list) › masks the payment type with the same allow-list`; `mask.test.ts › small coverage gaps › masks payment types and countries in the summary too`.

## 3. Tokens

| Rule | Reason | Test |
|---|---|---|
| Token types: `PERSON`, `COMPANY`, `PARTY`, `IBAN`, `ACCOUNT`, `ATM`, `EMAIL`, `PHONE`, `CARD`, `REF`, written `KIND_n`. | The analyst and the LLM can still see what kind of value was there. | `mask.test.ts › tokens` (all tests) |
| The same value always gets the same token. Comparison ignores case, spacing and diacritics; for IBANs and accounts it also ignores separators. | Repeated counterparties stay recognisable. | `mask.test.ts › tokens › gives the same value the same token, ignoring case, spacing, diacritics and IBAN formatting` |
| All column values are registered before any text is masked, in row order, so token numbers follow row order and are stable, and an earlier row's description gets the token of a later row's counterparty. | Same input, same tokens; a name is masked even before its own row. | `mask.test.ts › payment_desc (allow-list) › registers every name first: an earlier row's description gets a later row's token, numbered in row order` |
| A counterparty with only an IBAN keeps its IBAN token everywhere, never a `PARTY` token. | The summary uses the IBAN as its name. | `mask.test.ts › tokens › gives an IBAN-only counterparty its IBAN token everywhere, never a PARTY token` |
| Token-shaped text that is already in the input (`PERSON_1`, `ID_123`, any case) becomes `[REDACTED]`. | The leak check never has to trust anything that looks like a token. | `mask.test.ts › token-shaped text in the input › is redacted by the masker` |
| `unmask` puts originals back. A single name word that was masked comes back as the full name. `[REDACTED]` cannot be restored. | Tokens map to the first-seen full value. | `mask.test.ts › unmask` (all tests) |

## 4. Names

| Rule | Reason | Test |
|---|---|---|
| Classification: `ATM` for `ATM` + digits; `COMPANY` if the name contains a company form (`UAB`, `Ltd`, `GmbH`, …; short forms such as `AS`/`AB`/`SA` only in exact upper case); `PERSON` for 1–3 capitalised letter-only words, optionally followed by an initial; otherwise `PARTY`. | Gives the reader the kind of party without the name. | `mask.test.ts › tokens › uses COMPANY…`, `› uses PERSON…`, `› uses PARTY…`, `› uses ATM…` |
| Before any matching, every invisible character is removed from names and text: all Unicode format characters (`\p{Cf}`: soft hyphen, zero-width characters, direction marks and isolates, tag characters, …), all default-ignorable code points (`\p{Default_Ignorable_Code_Point}`: variation selectors, ZWJ/ZWNJ, fillers, …) and U+180E. This happens before and after NFKC. A counterparty name that contains invisible characters is registered twice: with them removed and with each read as a space, so `Home⁦Garden UAB` masks both `HomeGarden` and `Home Garden`. ATM IDs are registered as written only. | An invisible character inside a name would split it into allowed words ("Sun⁦rise"), or, when removed, join two words that the description writes apart ("Home Garden"). | `mask.test.ts › payment_desc (allow-list) › masks a name of allowed words split by an invisible character`; `› masks a name whose words an invisible character joins in the name column…` |
| Known names are found first, before any other rule, in descriptions and payment types: the full name as a whole phrase of folded words (case, diacritics and full-width characters ignored), with the longest match winning. | A name must be masked wherever it appears, including in another row's description. | `mask.test.ts › payment_desc (allow-list) › replaces a counterparty name with the same token as the name column…`; `› replaces a name that belongs to another row's counterparty`; `› redacts names hidden with invisible or full-width characters` |
| PERSON: every capitalised word or hyphen/apostrophe piece of at least 3 letters that is not an allowed word or AML keyword also gets the name's token on its own. | "Loan return to Jonas" must not keep the first name. | `mask.test.ts › payment_desc (allow-list) › masks single words of a person name with the token of the full name` |
| COMPANY: the core name (the name without its company form) and every capitalised word of the core with at least 4 letters that is not an allowed word also get the company's token. | "Baltijos Prekyba" without "UAB" is still the company. | `mask.test.ts › payment_desc (allow-list) › masks the core name and long words of a company with the company token` |
| ATM: in descriptions, only the whole value as written in the column gets the ATM token (`ATM3703838` for column `ATM3703838`; a column written with a space, `ATM 3703838`, also matches both spellings). The bare digits never do. A different spelling is handled word by word: `ATM 3703838` for column `ATM3703838` becomes `ATM [REDACTED]` (number rules), and an ATM ID of at most 4 digits written that way stays and is then reported by the leak check (see §11). | Short ATM digits would otherwise mask quantities such as "Order 12 pcs". | `mask.test.ts › payment_desc (allow-list) › masks an ATM ID as a whole value`; `› does not mask a short ATM ID's digits elsewhere` |
| Words inside an email address are not matched as names, so the whole address becomes one `EMAIL` token. | Keeps the email token type and does not split the address. | `mask.test.ts › emails that contain a counterparty name › become one EMAIL token, not split by the name` |
| **Generic names**: a name made only of the words `cash, transfer, atm, withdrawal, deposit, payment, fee, top, up, card, refund` is masked in the counterparty fields (`PARTY_n`, never `PERSON`) but is **not** searched for in other text and is **not** a leak-check needle. The UI lists these names in a separate note, computed apart from the payload. | These words are evidence in descriptions ("Cash deposit"). | `mask.test.ts › counterparty names › made only of generic payment terms are masked in their fields but kept in other text` |
| Every other name, also one made only of ordinary words ("Sunday Gold"), is masked as a full phrase everywhere and is a whole-word leak-check needle. Its single words are masked on their own only if they are not allowed words ("Gold" alone stays). | Ordinary-word names still identify a party; their single words do not. | `mask.test.ts › counterparty names › made of ordinary words are matched as whole words by the leak check` |

## 5. Free text: descriptions and payment types

The steps run in this order. At the same position, the first detector that matches wins.

1. **Known names** become their tokens (§4).
2. **Detectors** run on the rest, in this order: token-shaped text, email, strict date, IBAN, card, phone, number.
3. **Words** that are left are kept only if they are allowed. Everything else becomes `[REDACTED]`.

Punctuation and spacing between words are kept.

### 5.1 Words

| Rule | Reason | Test |
|---|---|---|
| A word is kept only if it is on the allow-list. The list combines English and Lithuanian word lists, AML keywords, reference keywords, company forms (2+ letters) and country names, all folded. Plurals of allowed words (`-s`, `-es`, `-ies`→`-y`) are allowed too. | Fail closed: unknown words might be names or addresses. | `mask.test.ts › payment_desc (allow-list) › keeps allowed words and redacts every other word, keeping punctuation`; `mask-allowlist.test.ts` |
| Words that are also first names or surnames (exclusion lists) are never allowed, including through the plural rule. | "James" must not pass as the plural of "jam". | `mask.test.ts › payment_desc (allow-list) › does not keep a surname through the plural rule`; `› redacts addresses and words that are also names` |
| Unit words (`mg`, `pcs`, `kg`, …) are kept. | They are needed for quantities. | `mask.test.ts › units` |

### 5.2 Emails, IBANs, cards, phones, known accounts

| Rule | Reason | Test |
|---|---|---|
| Email → `EMAIL_n`. | Identifies a person. | `mask.test.ts › payment_desc (allow-list) › masks emails, phones and reference numbers with typed tokens` |
| IBAN (known country code + check digits; grouped in upper case, or unbroken in any case) → `IBAN_n`, using the column's token if it is a known IBAN. | Identifies an account. | `mask.test.ts › payment_desc (allow-list) › replaces an IBAN (spaced, dotted or dashed)…`; `mask.test.ts › lowercase IBANs` |
| A number equal to a known IBAN, account or ATM ID (compared without separators) → that column's token. | Same value, same token. | `mask.test.ts › payment_desc (allow-list) › uses the column's token for a known account number in the text`; `mask.test.ts › digit runs split by separators › gives a known account number the column's token, whatever the separators` |
| Card number (13–19 digits, plain or grouped) → `CARD_n`. | Identifies a card. | `mask.test.ts › payment_desc (allow-list) › masks card numbers with or without separators` |
| Phone (`+` and 8–15 digits, or a local number starting with 0 or 8 with at least one separator) → `PHONE_n`. Anything else that is long becomes `[REDACTED]`. | Identifies a person. | `mask.test.ts › phones` (all tests) |

### 5.3 Numbers

| Rule | Reason | Test |
|---|---|---|
| A number is a run of digit groups joined across **any** characters that are not letters or digits (spaces, punctuation, dashes, newlines, Unicode separators). It also includes words that mix letters and digits (`A39`). The only thing that ends a run is a standalone strict date (§5.4): whitespace between the date and other digits ends the run there. A date joined to more digits by punctuation alone is part of the run (`2026-03-0042`, `15.03.2026.4821`, `0042/03/2026`). | Personal codes, account numbers and reference numbers split by separators, or written to look like a date, must be caught as one number. | `mask.test.ts › digit runs split by separators › redacts … as one number`; `mask.test.ts › dates and years › treats a date joined to more digits by punctuation as one number…` |
| A number is kept only if it has **at most 4 digits** in total (decimals included), and any letters in it are only a unit or `x` (`250mg`, `x100`, `100x`; `x` with at most 3 digits). Otherwise it becomes `[REDACTED]`. | Four digits are too short to identify anyone; amounts and quantities stay readable. | `mask.test.ts › numbers in descriptions › keeps a number with at most 4 digits`; `› redacts a number with 5 or more digits, even next to a currency or a unit…`; `mask.test.ts › units` |
| A currency or unit next to a number never raises the 4-digit limit: its digits are counted with the number. | "EUR 39 001 010" is one 8-digit number, not a kept amount. | `mask.test.ts › numbers in descriptions › does not let a currency or unit pull more digits into a kept number`; `mask.test.ts › leak check details › counts digits next to a currency or unit…` |
| Letters attached to a number that are not a unit (`500EUR`, `ABC123`) make it `[REDACTED]`. | Only known unit shapes are safe. | Covered indirectly by `mask.test.ts › units › redacts numbers that are too long for their unit, and a lone x`; no direct test for `500EUR`. |

### 5.4 Dates

| Rule | Reason | Test |
|---|---|---|
| Only these date formats are kept: `YYYY-MM-DD` (optionally ` HH:MM[:SS]`), `DD.MM.YYYY`, `DD/MM/YYYY`, `MM/YYYY`, `MM.YYYY`, `YYYY-MM`, and with an English month name and a full 4-digit year: `15 Jan 2026`, `15 January 2026`, `Jan 15, 2026`, `Jan 15 2026`, `January 2026`. Years are 1900–2099. A year on its own is kept as a short number. | Dates are evidence. | `mask.test.ts › dates and years › keeps %s`; `mask.test.ts › payment_desc (allow-list) › keeps dates written with a month name…` |
| A date is kept only if it **stands alone**: no digit is joined to it through punctuation without whitespace, before or after (`DATE_START` / `DATE_END` in `lib/mask-config.ts`). Whitespace ends the run, so `Rent 01/2026, 02/2026` and `paid 02.08.2026 500 EUR` keep their dates. Otherwise the whole joined run is a number (§5.3): `REF_n` after a reference keyword, else `[REDACTED]`. | A strict date shape must not let extra digits ride along (`2026-03-0042` is an invoice number). | `mask.test.ts › dates and years › treats a date joined to more digits by punctuation as one number…`; `› keeps dates that whitespace separates from other digits` |
| Every other date format (`01/15/2026`, `2026.08.02`, `20260802`) is treated as a number, so it becomes `[REDACTED]` when it has more than 4 digits. | Unknown formats could be codes. | `mask.test.ts › dates and years › redacts other date formats as long numbers` |
| A full date (day, month and year) that is at least 5 years before the earliest transaction in the file becomes `[REDACTED]`. | It is probably a date of birth. | `mask.test.ts › dates and years › redacts a full date more than 5 years before the earliest transaction` |

### 5.5 Reference numbers

| Rule | Reason | Test |
|---|---|---|
| After a reference keyword (`invoice, inv, order, contract, agreement, reference, ref, receipt, booking, no, nr, fv, sf, faktura, faktūra` and the Lithuanian forms of sąskaita, užsakymas, sutartis) or after `#`, the **whole next number** becomes `REF_n`, with all digit groups joined as in §5.3, of any length or shape, including a date joined to more digits (`Invoice 2026-03-0042`). | Invoice, contract and order numbers can be linked to a person or company. | `mask.test.ts › reference numbers › masks any number after a reference keyword`; `mask.test.ts › dates and years › treats a date joined to more digits by punctuation as one number…` |
| Exception: a standalone strict date (§5.4) after a reference keyword stays a date (`Order 03/2026`, `Invoice 2026-08-02`). It never becomes a `REF` value, so it is never a leak-check needle. The old-date and birth rules still apply to it. The date does not end the keyword window: the next number right after it (separated only by whitespace) is still the reference (`Invoice 2026-03-15 0042` → `Invoice 2026-03-15 REF_1`). A word in between ends it, and a short quantity with a unit stays (`Order 03/2026 2 pcs`). | Dates are not identifiers; as a needle, the same date elsewhere would block the case. | `mask.test.ts › reference numbers › keeps a standalone strict date after a reference keyword as a date`; `› does not turn the same date elsewhere into a leak`; `› masks a number right after a date that follows a reference keyword` |
| Exception: a number with at most 4 digits stays as it is if a currency is right before or after it (`Invoice 500 EUR`, `Invoice €500`, `Invoice EUR 500`), or if a unit word follows it as a separate word (`Order 2 pcs`, `Order 1.5 kg`). | Amounts and quantities are evidence, not references. | `mask.test.ts › reference numbers › keeps a short amount with a currency or a short quantity with a unit…` |
| The keyword applies only to the very next word. Any word in between ends it (`Invoice for 2231` keeps 2231 as a short number). | A number further away is not the reference. | Same test (`Invoice for 2026`). |

### 5.6 Birth keywords

| Rule | Reason | Test |
|---|---|---|
| After `born, dob, birth, birthday, gimęs, gimusi, gim`, every number or date within the next 5 words becomes `[REDACTED]`. The keyword itself is kept only if it is an allowed word. | A date of birth identifies a person. | `mask.test.ts › dates and years › redacts every number within 5 words after a birth keyword`; `› counts the birth window in words` |

## 6. CSV parsing rules that affect masking

| Rule | Reason | Test |
|---|---|---|
| An invalid non-empty country code keeps the row. The country is `[REDACTED]` in the payload, shown as `XX (invalid)` in the counterparty table, a warning is added, the incomplete reasons get "N rows with invalid country code", and the row is never used for country risk flags. Empty cells are allowed. | The row is still evidence, but the cell could hold anything. | `parse-csv.test.ts › keeps rows with an invalid country code, warns and marks the case incomplete`; `flags.test.ts › never flags an invalid country code, even if a list contains it`; `mask.test.ts › invalid country codes` |
| If the `counterparty_name` column is missing (also a misspelled header such as "Counterparty Name") or appears more than once, the parser returns a fixed block message in `aiBlockedReasons`, adds a warning, and marks the case incomplete ("counterparty name column missing" / "counterparty name column duplicated"; with both counterparty columns missing, the existing "counterparty columns missing"). | Without one clear name column, names are never registered, so names in descriptions would rely only on the allow-list. | `parse-csv.test.ts › blocks the AI view and marks the case incomplete without a counterparty_name column`; `› blocks the AI view when counterparty_name appears more than once` |
| A missing `counterparty_iban` or `payment_type` column adds a warning and marks the case incomplete, without blocking. | Grouping and ATM detection are weaker, but masking is not affected. | `parse-csv.test.ts › warns and marks the case incomplete without counterparty_iban or payment_type, without blocking` |
| An invalid or empty currency skips the row (when the currency column exists). | Totals per currency would be wrong. | `parse-csv.test.ts › skips rows with an invalid or empty currency and marks the case incomplete` |
| An amount above 999,999,999.99 skips the row. | Implausible amounts are input errors. | `parse-csv.test.ts › skips rows with an amount above 999,999,999.99` |

## 7. Leak check (`checkLeaks`)

The last check before anything is shown or could be sent. It walks **every string** in the payload, deep: values, object keys, arrays, Maps and Sets. Numbers, booleans and `null` are not strings and are not checked (the payload has no `Date` objects, §8). Text is compared after folding (case, diacritics, full-width characters).

| Rule | Reason | Test |
|---|---|---|
| Before matching, the leak check removes the same invisible characters as the masker (§4), using its own pattern (`LEAK_CHECK_IGNORABLE`), not the masker's. Every value in the token map is also a needle with each invisible character read as a space. | A mistake in the masker's list cannot hide a split or joined name. | `mask.test.ts › findLeaks / checkLeaks › removes every format and default-ignorable character before matching`; `mask.test.ts › payment_desc (allow-list) › masks a name whose words an invisible character joins in the name column…` |
| Every original value in the token map is a needle. Values shorter than 4 characters, `REF` values and names made only of allowed words are matched as whole words only. | Catches any value the masker missed. | `mask.test.ts › findLeaks / checkLeaks › detects a deliberately leaked name…`; `› matches values shorter than 4 characters as whole words only`; `› finds a reference number…` |
| Extra needles: PERSON name parts and COMPANY core names and words (the same derivation as the masker, §4), and ATM digits. IBAN, account, card, phone and ATM values are also searched with all separators removed (from 6 characters). | A partly masked name or a reformatted IBAN is still a leak. | `› detects a leaked IBAN or ATM ID, also reformatted`; `mask.test.ts › small coverage gaps › finds a bare ATM ID in the leak check through its digits` |
| Not searched: purely numeric values under 5 digits, generic names (§4), single name words that are allowed words, and the tokens this masking run issued. Token-shaped text that this run did not issue is checked as it is. | Short numbers collide with row numbers and amounts; generic words are evidence. | `› ignores numeric values under 5 digits…`; `mask.test.ts › token-shaped text in the input › is not removed by the leak check unless this run issued it` |
| **Independent number rule**: any run of digits joined across non-letter, non-digit characters with **5 or more digits** is a leak of type `NUMBER`, unless it is a strict date that stands alone (no digit joined to it by punctuation without whitespace). The leak check has **its own** date pattern (`LEAK_CHECK_DATE`) with its own standalone rule, not the masker's. | A mistake in the masker's patterns cannot hide a personal code, account or reference number. | `› reports any number with 5 or more digits as a NUMBER leak, also without a token`; `› counts a date joined to more digits by punctuation as one number, and keeps standalone dates`; `mask.test.ts › digit runs split by separators › is found by the leak check as a known value or as a long number` |
| **Flag reasons**: in every object with `reason`, `severity` and `rowNumbers`, the reason must equal the text rendered from its `reasonTemplate` and `reasonParams`, and the parameters must pass `isValidReason` (known template, exactly the template's parameter names, only allowed values). Then its digits are neither counted nor matched against numeric values; names are still searched. Any mismatch is a leak of type `REASON`, and the reason is then checked as ordinary text. Rendering uses the default `flagsConfig`. | Our own amounts, percentages and row numbers are not identifiers; a reason that is not exactly the template could carry anything. | `mask.test.ts › findLeaks / checkLeaks › flag reasons` (all three tests) |
| **Plain-data check** (`createSafeToSend`, before `checkLeaks`): the payload may hold only plain objects and arrays, strings, finite numbers, booleans and `null`. A `Date` (no exception), `undefined`, `toJSON` (own or inherited), accessor, `String`/`Number` wrapper, `Map`, `Set`, class instance, function, `BigInt`, non-finite number or cycle is an `error` result (`TypeError`). So `JSON.parse(safe.body)` equals `safe.payload`. | `JSON.stringify` must write exactly what the leak check read; a `toJSON` or wrapper object could hide a name from the walker, and a `Date` would be written as a string the check never read. | `safe-to-send.test.ts › createSafeToSend › rejects data that JSON.stringify would write differently…`; `› the payload of both demo cases › has a body that means exactly what the checked payload means` |
| **Strict date fields**: a string at exactly one of the full paths `transactions[i].date`, `summary.excluded[i].date`, `summary.counterparties[i].firstDate` or `summary.counterparties[i].lastDate` (`DATE_PATHS`) must be exactly `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm`: year 1900–2099, a real calendar day, upper-case `T`, no seconds, no zone, no space. A valid one is not digit-counted. Anything else is a leak of type `DATE` and is also checked as ordinary text (so a name or long number in it is reported too). The same key at any other path (`date` in the profile or in a nested object, `firstDate` in the totals) is ordinary text. Free text keeps the looser `LEAK_CHECK_DATE` rule, which also allows seconds and a space. | Only the fixed date fields can carry a date; a future or free-text field must not pass as one, and nothing looser than the payload format may pass in a date field. | `safe-to-send.test.ts › the strict date check in the leak check` (all three tests) |
| A long number that is also a registered value is reported once, under its token type. | Clear report. | `› reports a long number that has a token once, under its token type` |
| The report contains values (for tests only), types and payload paths. The UI gets only types, row numbers and field names, never the values. Field names come only from a fixed list of known fields (`FIELD_LABELS` in `lib/ai-view.ts`); any other path step, including an object key, is never shown ("unknown field", "name of a field in IN totals"). | The leak report itself must not show data, and an object key can be a leaked value. | `mask.test.ts › leak check details › reports where a leak was found, as paths and types only`; `ai-view.test.ts › buildAiView › returns no payload when the leak check finds an original value…`; `ai-view.test.ts › describePath › uses only fixed field labels, never a step of the path`; `› never shows a leaked object key in the leak report` |
| The locations in a `createSafeToSend` failure are sanitised: a path step is kept only if it is an array index, the marker `(key)` or a name from a fixed list of payload fields (`KNOWN_FIELDS`); any other step, e.g. a currency or a leaked name used as an object key, becomes `(data key)`. | A location must never carry a value or a key built from data. | `safe-to-send.test.ts › createSafeToSend › reports locations with only indexes and known field names…` |

## 8. Fail-closed behaviour

| Rule | Reason | Test |
|---|---|---|
| `buildAiView` returns exactly one of four states: `clean` (the only state with a payload, deep-frozen; it also carries `safe`, the `SafeToSend` made by `createSafeToSend`, and `masked` is `safe.payload`; the leak check is not an injectable step), `leaks` (no payload; leak count, rows, fields and types only), `error` (no payload; error type only), `blocked` (no payload; the parser's fixed block messages only). | No path returns a payload that failed or was not checked. | `ai-view.test.ts › buildAiView` (all tests) |
| When the parser returns block messages (§6), `buildAiView` returns `blocked` without masking anything, and the tab shows "What AI sees is blocked – nothing can be sent to AI" with the messages. | A file whose names cannot be registered must not produce a "clean" payload. | `ai-view.test.ts › buildAiView › returns the blocked state without masking when the parser blocks the file` |
| Any exception in masking, flags or the leak check gives the `error` state. | Fail closed. | `ai-view.test.ts › buildAiView › returns only the error type when masking throws…`; `› returns the error state when the leak check itself throws` |
| The error type shown is a built-in error name (`Error`, `TypeError`, …); any other name becomes `UnknownError`. The message is never shown. | Error messages and custom names could contain data. | `ai-view.test.ts › error type and logging › shows only built-in error names, never a custom name or the message` |
| In development only, the error type and the `at …` stack frames are logged to the browser console. The message and the first stack line are never logged. | Debugging without logging data. | `ai-view.test.ts › error type and logging › logs only the error type and stack frames, and only in development` |
| The "What AI sees" tab has an error boundary: a render error shows "Masking failed (Type) – nothing can be sent to AI" and does not affect the other tabs. A new upload clears it. | One failure must not remove the analysis, and must not stick after a new file. | Not covered by an automated test (UI component). |
| The masked tables (profile, flags, counterparties, transactions) and raw JSON are rendered only in the `clean` state, and show dates and the profile exactly as they are in the payload. | Nothing unchecked is shown as "what AI sees". | Not covered by an automated test (UI component). |
| The masking config, the allow-lists, the currency and country lists and `flagsConfig` are deep-frozen. | No importer can weaken masking or the leak check at runtime. | `ai-view.test.ts › mask config › is frozen…`; `ai-view.test.ts › lists that control masking › are frozen` |

## 9. End-to-end guarantees

| Rule | Reason | Test |
|---|---|---|
| For the demo files and a messy fixture, no raw identifier from the CSV appears anywhere in the serialised payload. This is checked **without** `findLeaks`, with its own word list, digits joined across any separator, and its own strict date pattern: only valid dates (month 1–12, day 1–31, year 1900–2099) that stand alone are skipped, so invalid or joined date shapes (`3900-10-10`, `99/99/1234`, `2026-03-0042`) are checked as numbers. | Proves the product rule independently of the masker and the leak check. | `mask.test.ts › raw input values never reach the payload (checked without findLeaks)`; `› does not treat invalid or joined date shapes as dates` |
| The same test finds dates of birth in the raw CSV on its own: any date (numeric or with a month name) within 5 words after a birth keyword, and any full date at least 5 years before the earliest transaction. None may appear in the payload, either as written or as digits. Its keyword list, window and age limit are written in the test, not read from `lib/mask-config.ts`. | The leak check and the number rule skip strict dates, so dates of birth need their own net. | `mask.test.ts › raw input values never reach the payload (checked without findLeaks) › collects the identifiers it checks…` and the per-file tests |
| The demo files and the messy fixture pass the leak check. | Real-shaped data is clean. | `mask.test.ts › messy fixture › passes the leak check`; `mask.test.ts › demo files` |
| 50,000 rows with 5,000 counterparties are masked and checked in under 10 seconds. | Usable on real exports. | `mask.test.ts › performance` |
| For both demo cases, `computeFlags` and the payload body of `createSafeToSend` equal the golden files in `lib/__tests__/__golden__/` (flags and indented body JSON; line endings ignored). | Any change in a result, for example from rewriting a regex for a browser, must be seen and approved. Regenerate only after review: `WRITE_GOLDEN=1 npx vitest run lib/__tests__/safari-lock.test.ts`. | `safari-lock.test.ts › golden output of the demo cases` (all tests) |

## 9a. Browser support

Target: **Safari 16.4 and newer** (also the Next.js 16 default floor). Chrome, Edge and Firefox are newer. All regexes are compiled when their module loads, so a missing feature would blank the page. The code uses (minimum Safari version): regex lookbehind, also variable-length (16.4, the reason for the floor); `\p{…}` property escapes incl. `Default_Ignorable_Code_Point`, named groups and the `u` flag (11.1); `matchAll` (13); `flatMap` (12); private class fields `#map` (14.1); `??=` (14); `WeakSet` (9); `normalize` (10); `Blob.text()` (14), `Blob`, `URL.createObjectURL` and `a.download` (10.1); `Intl.NumberFormat` / `toLocaleString("en-US")` and `localeCompare` (10); `Object.hasOwn` (15.4, `lib/auth-error.ts` only). Dates are never parsed from strings by the browser (`parseDate` uses a regex and `Date.UTC`). Not used: the `v` and `d` regex flags, `structuredClone`, `findLast`, `.at()`, `replaceAll`, `toSorted`, `Object.groupBy`, `Set` methods. `.at()` and `replaceAll` appear in tests only.

Tests run in Node (V8), not in Safari's engine (JavaScriptCore). Not provable by tests, to check by hand in Safari 16.4+: the New case page loads without a console error; both demo files give the same flags and the same "Show raw JSON" text as Chrome; a large file (20–50k rows) analyses without "script taking too long"; the counterparties CSV downloads; table sorting matches Chrome (`localeCompare` uses the browser's ICU, display only).

## 10. Where the code differs from the stated plan

These are listed, not changed.

1. **Units and currencies attached to a number after a reference keyword.** The plan keeps "a number of at most 4 digits directly followed by a unit" after a reference keyword. The code keeps it only when the unit is a **separate word**: `Order 2 pcs` stays, but `Order 2pcs` becomes `Order REF_1`. The same applies to currencies: `Invoice 500EUR` becomes `Invoice REF_2`. This is stricter than the plan (nothing leaks), but it loses a quantity or an amount. There is no test for the attached forms.
2. **Old-date rule.** The plan does not mention it, but the code also redacts any full date that is at least 5 years before the earliest transaction (§5.4). This is stricter than the plan.
3. **Leak check independence is partial.** The date pattern and the 5+-digit number rule are independent of the masker, as planned. The name needles, however, use the same helpers as the masker: name parts, company cores, the generic-name test and the allow-list (`isIdentifyingWord`). If a real name word were wrongly on the allow-list, the masker would keep it as a single word, and the leak check would not search for it either. The full name phrase is always a needle. The raw-CSV end-to-end test (§9) does not depend on these helpers.
4. **Flag reasons in the leak check.** The plan says "any joined run of 5+ digits is a leak unless it is a strict date". Flag reasons are the one exception: a reason that exactly equals its rendered template with valid parameters is not digit-counted (§7). Any other reason is a `REASON` leak.

5. **Date fields are stricter than free text.** In a date field only `YYYY-MM-DD` and `YYYY-MM-DDTHH:mm` pass (§7); the same date written with seconds or a space is clean in a description (`LEAK_CHECK_DATE`, §5.4), because the masker keeps those forms there.

## 11. Known limitations

Found in the review of 2026-11-23 and deliberately not fixed yet. One line each.

- **Leak-check needles come only from the token map.** Values that are only `[REDACTED]` (third-party names, addresses, invalid country or currency text) have no second check, except the 5+-digit number rule.
- **Names of allowed words split by a hyphen or space.** A counterparty such as `Sunrise UAB` written as `Sun-rise` or `Sun rise` in a description is kept as allowed words, and the leak check does not match it.
- **Short ATM IDs written with a space.** Column `ATM123` and description `ATM 123 withdrawal` is a false leak that blocks the case (§4).
- **The leak check walks objects, not the serialised JSON.** `createSafeToSend` rejects anything `JSON.stringify` could write differently (§7, plain-data check); the payload holds no `Date` objects.
- **A real transaction at exactly 00:00 shows as a date only.** The time is lost, because 00:00 is how a source without a time is written (accepted for now). Seconds are always dropped.
- **Helpers ignore the `config` argument.** The allow-list cache and the generic-name test always use the default `maskConfig`.
- **Reasons are verified with the default `flagsConfig`.** Flags computed with another config fail the check as `REASON` (fails closed).
- **Development error log.** The stack-frame filter logs nothing in Firefox or Safari, and would log a message line that starts with "  at ".
- **Parser `catch {}` blocks.** They hide the real error type; if the outer one fires after the row loop, all transactions are returned together with "file could not be parsed".
- **Parser warnings contain raw cell values.** Fine while they stay in the browser; they must never be saved or sent with a case.
- **Phone numbers longer than 15 digits** keep their last group (`+370 612 34567 8901 2345` → `PHONE_1 2345`).
- **Digits split by allowed words stay** (`3900 and 1010 and 001`): each group has at most 4 digits.
- **A real name equal to a generated key** (`(unknown, row N)`) merges two counterparties in the summary; the kept value holds only a row number.
- **Weak citations:** the demo test does not assert `isAtm` or the summary counts, totals and dates; `unmask` restoring a full name from one name word, the `XX (invalid)` country display, `computeFlags` throwing, the CARD and PHONE compact needles, and a name of `-` are not tested.
- **Untested branches that work in probes:** case-sensitive short company forms (`Ona Sa`, `Mario SpA`), hyphen and apostrophe name parts, the old-date rule with `May 14, 1990`, lower-case grouped unknown IBANs, `500EUR` / `ABC123`, and attached units after a reference keyword (§10.1).
- **`ai-view.test.ts` `isRawFree`** checks only four demo values (the raw-CSV test in `mask.test.ts` is the full check).
- **No server-side check yet.** The future client call to `/api/narrative` must accept only `SafeToSend` and send `safe.body`. The route must verify the user, validate the payload shape and size, repeat the checks that need no token map (long numbers, flag reasons), and rate-limit.
- **No `supabase/migrations/` folder yet**, although CLAUDE.md requires one for schema changes.
