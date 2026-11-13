---
description: Run the Supabase, Next.js and Vercel security scanners in parallel and merge their findings into one report
allowed-tools: Agent
---

Run a full security scan of this project. This is a report-only task: do not edit, create or delete any file, and do not change any Supabase or Vercel setting.

## Step 1: dispatch all three scanners in parallel

In a SINGLE response, make three Agent tool calls at the same time (not one after another), one for each subagent:

1. `subagent_type: "supabase-security-scanner"`
2. `subagent_type: "nextjs-security-scanner"`
3. `subagent_type: "vercel-security-scanner"`

Give each the same short prompt: "Audit this project in your area and report findings grouped by severity. Report only: do not change any code or settings." Do not wait for one to finish before starting the next. If a scanner fails or cannot run, note that in the report and continue with the others.

## Step 2: merge into one report

After all three have finished, combine their findings into a single report with these sections, in this order: **Critical**, **High**, **Medium**, **Low**. Write "None found" under an empty section. All three scanners use the same severity rubric and the same fields.

- Each finding keeps its location, risk, what could go wrong, and suggested direction.
- Tag every finding with the scanner(s) that flagged it: `[supabase]`, `[nextjs]`, `[vercel]`.
- Deduplicate: if two or more scanners report the same underlying issue (same location or same root cause, for example the service_role key exposed in client code), list it once, keep the clearest wording, and tag it with every scanner that flagged it. If the scanners rated it differently, use the higher severity and say so in one short note.
- Never include a secret value in the report, not even partially. Names and locations only.

End the report with a short "Coverage" section listing, per scanner, anything it could not check (for example no Vercel access, no deployment yet, the Supabase read-only safeguard missing, or code that does not exist yet). Then stop. Do not fix anything and do not propose to apply fixes unless the user asks.
