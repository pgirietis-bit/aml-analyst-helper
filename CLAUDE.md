# AML Case Assistant

## Goal
Help AML analysts at e-money/payment institutions document alert investigations:
counterparty summary, narrative draft, investigation log. The analyst always decides.

## Stack
Next.js (App Router, TypeScript), Supabase (Auth + RLS), OpenRouter, Vercel. Tests: Vitest.
Base: official `with-supabase` Next.js starter.

## How to work with me
- **Language:** everything in English: code, comments, UI text, commit messages, docs, file names.
- **Only do what I ask.** Do not create files, pages, features, dependencies or refactors I did not request. If you think something extra is needed, suggest it and wait for my answer.
- **Ask before acting if anything is unclear.** If a request is ambiguous, has more than one reasonable approach, or could change existing behaviour, ask me first. Do not guess.
- Before larger changes, give me a short plan (files to touch, what changes) and wait for my OK.
- Keep changes small and focused. Explain briefly what you changed and why.
- **Never run `git push` (to any branch) until I explicitly say so.** Also do not deploy or change Supabase/Vercel settings unless I ask.
- Reports and review summaries: max ~20 lines, findings only (severity, file, one-line fix). No recap of what went well.

## Git workflow
- **Every new feature or fix gets its own branch**, created from an up-to-date `main` (`git checkout main && git pull`, then `git checkout -b feat/<short-name>` for features or `git checkout -b fix/<short-name>` for fixes, e.g. `feat/csv-upload`, `fix/logout-clears-case-data`). Never work directly on `main`.
- When the feature is done and tests pass, tell me and **wait for my permission to push**. Only after I say so, push the branch and open a pull request to `main` with a clear description of what was done and how to test it.
- **Never merge without my explicit approval.** Wait until I say the PR can be merged.
- After merging: switch to `main`, pull, then **delete the branch both locally and on GitHub** (`git branch -d <branch>` and `git push origin --delete <branch>`).
- Never run commands that discard uncommitted work or rewrite history without asking me first: git checkout -- <file>, git checkout ., git restore, git reset --hard, git clean, git stash drop, git rebase, git push --force. To undo part of a file, edit it back by hand or save a copy first (git stash / git diff > backup.patch).

## Commit messages
- Every commit message must clearly describe **what was done**, in English, imperative mood, max ~72 characters in the first line. Add a short body if more context is useful.
- Good: `Add CSV upload with PapaParse on New case page`, `Mask IBANs and personal codes in transaction references`, `Fix pass-through flag ignoring amounts within 10%`.
- **Not allowed:** vague messages like `fixed`, `updated`, `changes`, `wip`, `fix bug`, `update files`.
- One logical change per commit; do not mix unrelated changes.

## Git and secrets
- **Never commit or push any env files** to GitHub: `.env`, `.env.local`, `.env.example`, `.env.*` or similar. Keep them in `.gitignore` with a broad `.env*` pattern.
- Never put API keys, tokens or passwords in code, comments, tests, logs or commit messages.
- Before every commit, check `git status` and make sure no env or secret files are staged.

## Input format
- One CSV file = one customer account. Columns (from a real e-money institution export):
  `date, direction, amount, currency, counterparty_name, counterparty_iban, counterparty_country, payment_type, payment_desc, payment_status`
- Be tolerant of messy data: direction may be `IN`, `IN (credit)`, `OUT`, `OUT (debit)`; `counterparty_iban` may be an internal account number or `-`; ATM withdrawals have names like `ATM3703838`; delimiter may be `,` or `;`; amounts may use `1 234,56`; IDs may repeat. Never crash on a bad row: skip it and show a warning.
- `payment_status`: `accepted` counts in totals; `rejected` and `in progress` are excluded from totals but shown and flagged.

## Flags
- Every flag has a severity: **red** (high risk) or **yellow** (medium risk), and a short human-readable reason.
- All thresholds, keyword lists and country lists live in one config file (`lib/flags-config.ts`) so they can be changed without touching logic.

## Masking
Rules are specified in docs/masking-spec.md. When changing masking, update the spec and the tests in the same commit.

## Non-negotiable product rules
- Raw (unmasked) data NEVER leaves the browser. Only masked data goes to API routes, OpenRouter or Supabase.
- The token map (token -> real value) lives only in browser memory. Never persist or send it.
- **Nothing that can identify or be linked to a real person, company or account may leave the browser.** Mask: counterparty names, the account holder's name, IBANs and account numbers, ATM IDs, personal codes, emails, phones, addresses, and reference numbers (invoice/contract/order numbers) – everywhere they appear, including inside `payment_desc`.
- `payment_desc` is evidence: keep its words (e.g. "Loan return", "Invoice", product names) and mask only the identifiers inside it. Any value from the name/IBAN columns that also appears in `payment_desc` must be replaced with the same token.
- Kept as-is: amounts, dates, currencies, country codes, direction, payment type, payment status.
- Tests must prove that no original identifier appears anywhere in the masked output.
- Before changing masking, read docs/masking-spec.md. Any change to masking must update the spec and tests in the same commit.
- All LLM calls are server-side only. Keys only in env vars.
- Never rely on the proxy alone for auth. Every route handler and server action must verify the user server-side (supabase.auth.getUser(), not only getClaims) through one server-only data-access module (`import "server-only"`), and scope every query to that user's ID.
- That module is `lib/supabase/require-user.ts`: it is the only file that imports `lib/supabase/server.ts`, and all server-side Supabase calls live in it. `getClaims()` is used only in the proxy. Every page, route handler, server action and data function that reads or writes user data calls `requireUser()`/`getUser()` itself; never rely on the layout alone. `lib/__tests__/data-access.test.ts` enforces the parts that can be checked automatically: only the module loads the server client (any import form), `getClaims` only in the proxy, no direct Supabase calls in server files outside `lib/supabase/`, every `app/**/route.ts` loads Supabase only through the module, and every `app/api/**/route.ts` and `"use server"` file calls `getUser()`/`requireUser()` (comments ignored). For pages and data functions the rule is checked in review.
- Every table has RLS: users see only their own rows. Every schema change is committed as a SQL migration in `supabase/migrations/` (RLS enabled, policies using auth.uid() with USING and WITH CHECK pinned to the owner).
- Auth must fail closed: if Supabase env vars are missing, block access instead of skipping the check.
- Redirects only to relative paths starting with "/" (never "//" or full URLs).
- Every AI output is labelled "AI-generated draft – review required".
- Every factual statement in an AI narrative must cite its source row numbers or counterparty tokens; no unsupported facts. The only exceptions are the analyst decision line and the code-checked no-flags line (`No rule-based flags fired.`, only when no flags fired). The server checks every citation and returns warnings for invalid or missing ones.
- The app never decides or auto-closes a case: AI only drafts, the analyst decides. UI text never claims to replace analysts or reduce headcount.
- The `/api/narrative` route never trusts the browser: it re-validates the payload (schema, size, token formats, masked text) without the token map, and sends only the checked request body to the model.
- Use only fictional sample data. Never add real customer data to the repo.
- Counterparty summary and flags are deterministic code, not LLM.
- Pages never render free text from the URL (e.g. /auth/error shows only fixed messages for known codes).
- Content Security Policy is nonce-based and set in proxy.ts; connect-src allows only 'self' and the Supabase origin. Any new external origin needs my approval.

## Planned structure
lib/mask.ts, lib/summary.ts (+ tests), app/api/narrative/route.ts, app/api/delete-my-data/route.ts,
app/(app)/new, app/(app)/cases, sample-data/*.csv