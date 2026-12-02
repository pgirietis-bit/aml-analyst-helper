# AML Case Assistant

**Does the paperwork for AML analysts, so they can spend their time on real cases.**

AML analysts at e-money and payment institutions spend a large part of their day on manual documentation: copying transactions into spreadsheets, sorting counterparties, writing the investigation narrative and keeping the investigation log. In our interviews with practitioners, analysts said this manual work can take up to half of their working time.

AML Case Assistant takes a customer's transaction export and turns it into audit-ready documentation:

1. **Counterparty summary with risk flags** – deterministic code, no AI. Who sent and received money, how much, how often, first and last activity, and rule-based flags (high-risk countries, pass-through, many small inbound payments, rejected or pending payments, keywords).
2. **AI narrative draft** – a structured draft (Summary → Customer → Trigger → Activity and analysis → Counterparty review → Draft conclusion) where **every statement cites its source rows**, so quality control can check it.
3. **Investigation log** *(next stage)* – saved cases with an audit trail of who did what.

> **AI drafts, the analyst decides.** The app never closes, escalates or reports a case on its own.

**Status:** working MVP, invite-only demo at [aml-analyst-helper.vercel.app](https://aml-analyst-helper.vercel.app). Demo data only – all names, IBANs and companies in this repository are fictional.

---

## How it works

```
CSV export ──► parse + validate ──► counterparty summary + risk flags      (browser, no AI)
                                          │
                                          ▼
                                 mask identifiers in the browser
                                 ("What AI sees" tab – analyst reviews)
                                          │  masked data only
                                          ▼
                          /api/narrative (server re-validates everything)
                                          │
                                          ▼
                           LLM via OpenRouter (zero-data-retention only)
                                          │
                                          ▼
              draft with [row] citations ──► citation check ──► names restored in the browser
```

## Privacy by design

Compliance teams cannot send customer data to an AI provider, so the design starts there:

- **Raw data never leaves the browser.** Names, IBANs and account numbers, ATM IDs, personal codes, emails, phones and reference numbers are replaced with tokens (`PERSON_1`, `IBAN_2`, …) before anything is sent – including inside free-text payment descriptions.
- **Allow-list masking, fail closed.** In descriptions only known dictionary words, AML keywords, dates and amounts survive; everything else becomes `[REDACTED]`. If masking or the leak check fails, nothing is sent to AI (the summary still works).
- **The token map stays in browser memory.** It cannot be serialized or copied, and is used only to restore names in the AI draft locally.
- **The server trusts nothing.** `/api/narrative` re-validates the payload without the token map (schema, size, token formats, masked text) and sends only the exact checked body to the model.
- **Zero-data-retention models only**, requested on every call; no models from providers that keep prompts.
- **Analyst sees exactly what AI sees** and must confirm it before sending.

Full rules, test links and known limitations: [`docs/masking-spec.md`](docs/masking-spec.md).

## Traceability

Every factual statement in the AI narrative must end with its source – row numbers (`[rows 4, 7]`), a counterparty token or the customer profile. The server checks every citation and warns about non-existent rows, paragraphs without a source, missing analyst-decision wording and decision-like phrases ("should be closed", "file a SAR"). The model is not allowed to compute new numbers – totals, statistics and flag reasons come from code.

## Tech stack

Next.js (App Router, TypeScript) · Supabase (Auth; row-level security arrives with the investigation log – no database tables yet) · OpenRouter · Vercel · Vitest · GitHub Actions

## Run locally

```bash
npm install
npm run dev          # http://localhost:3000
npx vitest run       # tests
npx tsc --noEmit     # typecheck
```

Requires your own Supabase project and OpenRouter API key in `.env.local` (never committed). Without Supabase configuration the app blocks access instead of skipping authentication.

## How this is built

We are two co-founders: one builds the product, the other brings hands-on AML analyst experience from e-money and crypto companies and leads the conversations with analysts. We shape the product together from those conversations. The code is written with [Claude Code](https://claude.com/claude-code) as the coding agent, under strict guardrails:

- **[`CLAUDE.md`](CLAUDE.md)** – the non-negotiable product and security rules the agent works by.
- **Small branches and PRs** – one feature per branch; every PR runs CI (tests, typecheck, lint, build).
- **Independent review** – a fresh session with a separate reviewer agent and security scanners reviews each change before merge.
- **Hard guardrails, not just instructions** – pushing and merging always require explicit human approval, and a hook blocks the agent from finishing while tests or typecheck fail.
- **A human merges.** Nothing reaches `main` without the maintainer's approval.

## Roadmap

See [`docs/roadmap.md`](docs/roadmap.md).

## License

Copyright © 2026 the authors. All rights reserved. The code is published for reference and review; no permission is granted to use, copy, modify or distribute it without written consent.
