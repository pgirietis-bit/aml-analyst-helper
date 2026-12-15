# Roadmap

Built in small stages: each stage is one or more small pull requests, each reviewed and merged by a human.

## Principles that never change

- Raw customer data never leaves the analyst's browser; only masked data reaches the server or AI.
- The token map (token → real value) stays in browser memory and is never stored or sent.
- API keys live on the server only.
- Every AI output is labelled "AI-generated draft – review required".
- Every statement in an AI narrative cites its source rows; the server checks the citations. The only exceptions are the analyst decision line and the code-checked line saying that no flags fired.
- AI drafts, the analyst decides. No automatic closing, escalating or reporting of cases.
- Every database table has row-level security (users see only their own rows).
- Fictional demo data only in this repository.

## Done

- **Counterparty summary and risk flags** – tolerant CSV parsing, per-counterparty totals and activity dates, rule-based flags (high-risk country, pass-through, many small inbound payments, rejected or pending payments, keywords). Thresholds and lists live in one config file.
- **Browser-side masking** – allow-list masking of descriptions, consistent tokens across all columns, leak check, fail closed. Specification: [`masking-spec.md`](masking-spec.md).
- **Safe sending** – only payloads produced by the masking step can be sent; the token map cannot be serialized or copied.
- **AI narrative draft** – structured narrative with row citations, server-side re-validation of the payload, citation checks, rate limiting, zero-data-retention models only.
- **Security foundations** – nonce-based Content Security Policy, authentication that fails closed, one server-only data-access module enforced by tests, invite-only access (public sign-up disabled in Supabase; the app has no sign-up form).
- **Engineering guardrails** – CI on every pull request (tests, typecheck, lint, build); push and merge always need human approval; a hook blocks the coding agent from finishing while tests or typecheck fail.

## Next

1. **Narrative v2** – code-computed country statistics and payment frequency; Trigger rewritten as one-sentence "Major / Minor red flag"; Activity split into Incoming and Outgoing; citations as small numbered references that don't get in the way of reading.
   - Deferred: typology hints (based only on flags and keywords), until the synthetic test generator can evaluate them.
   - Follow-up pull request: "Leak check: false positives on fixed reason/template/risk-level text".
   - Rate limit refused narrative requests (before first real clients).
   - Recompute the flags on the server from the masked transactions, so a changed browser cannot drop or add one (before cases are saved).
2. **Synthetic test generator** – thousands of fictional cases with an answer key (which flags must fire, which identifiers must never reach AI), run on every pull request; browser tests in CI; harder pass-through cases; measuring the known limitation of company names made only of dictionary words.
3. **Investigation log** – saved cases (masked only) with row-level security and SQL migrations, case history, an audit trail of who did what, "Delete my data", and a shared rate limit.
4. **Analyst's own narrative template** – each analyst uploads their template once; AI follows its structure, with the same citation rules. Templates are checked for identifiers before saving.
5. **Large files** – parsing and masking in a background worker for big exports.
6. **Design and landing page.**

## Later

- Narrative wording: prefer counterparty names over IBANs in prose.
- Narrative wording (low priority): the model sometimes writes row numbers in prose outside the source bracket and adds filler such as "is not diminished by this". Watch for it in real-model runs; no new check for now.
- Column mapping, so exports from different AML / back-office systems work without reformatting.
- Adverse media search support.
- Mixed-currency ranking: top counterparties are ranked by totals summed across currencies without conversion.
- Model comparison across zero-data-retention providers, including EU-based options.
- Compliance documentation for customers: data processing agreement, list of subprocessors, AI Act transparency assessment, security overview.
- "Alert from your system" field: the analyst pastes the alert from their own monitoring system as context for the narrative. Ask about it at demos.
- "Final version" export for quality control: the narrative without the "To check" items.
- Investigate before the demo security scan: two inline-style CSP errors appear on every protected page load in a production build (since 2026-12-09).
- money-flow reads Pass-through reasonParams (outRow/inRows); update it when feat/pass-through-transit (new F2 shape, F6) is merged.
- Money flow: should flagged or excluded inflows show ▲/●/× like outflows? (design question, before the Overview PR)
- Manual check with AI credits: edited-draft confirm on file, sample, paste and profile changes (PR 3 moved them).
