---
description: Run the three security scanners in parallel on only the files changed on this branch versus main, then merge their findings into one report
allowed-tools: Agent, Bash(git branch:*), Bash(git merge-base:*), Bash(git diff:*), Bash(git status:*), Bash(git log:*)
---

Run a security scan limited to what changed on the current branch. Run it after each feature branch, before merging. This is a report-only task: do not edit, create or delete any file, and do not change any Supabase or Vercel setting.

## Step 1: find the changed files

Use read-only git commands only:

1. `git branch --show-current` to get the current branch. If it is `main`, stop and tell the user to switch to a feature branch.
2. Compare against `main` (use local `main`; use `origin/main` only if local `main` does not exist). Get the files changed on this branch since it diverged: `git diff --name-status main...HEAD`.
3. Also include uncommitted work: `git status --short` (staged, unstaged and untracked files). Merge both lists into one deduplicated list of changed files, noting added, modified, deleted and renamed.
4. If the list is empty, report "No changes versus main, nothing to scan" and stop.

Never include the contents of env or secret files in anything you pass on; list their names only.

## Step 2: dispatch all three scanners in parallel

In a SINGLE response, make three Agent tool calls at the same time (not one after another), one for each subagent:

1. `subagent_type: "supabase-security-scanner"`
2. `subagent_type: "nextjs-security-scanner"`
3. `subagent_type: "vercel-security-scanner"`

Give each the same prompt, with the changed-file list inserted:

"Audit only the changes on branch `<branch>` versus `main`. Focus on these changed files and what they touch, not the whole codebase: <list with status>. Read them in full and follow their imports or callers only as far as needed to judge the change. Report findings grouped by severity. Report only: do not change any code or settings."

Add scanner-specific guidance:
- **supabase-security-scanner:** focus on changed migrations, SQL, policies, storage config and Supabase client code. Check live database state only for tables, policies or buckets that the changed files create or modify. If nothing Supabase-related changed, say so.
- **nextjs-security-scanner:** focus on changed pages, components, Server Actions, route handlers, `proxy.ts`/middleware and data-access code, plus anything they import that handles auth or data.
- **vercel-security-scanner:** focus on changed `next.config.*`, `vercel.json`, env-related files, `.gitignore`, and any new secret-like values in the changed files or the branch's commits. Check live Vercel settings only where the change affects them. If nothing deployment-related changed, say so.

Do not wait for one to finish before starting the next. If a scanner fails or cannot run, note that in the report and continue with the others.

## Step 3: merge into one report

After all three have finished, combine their findings into a single report with these sections, in this order: **Critical**, **High**, **Medium**, **Low**. Write "None found" under an empty section.

- Start with one line stating the branch and the number of changed files scanned.
- Each finding keeps its location, risk, and what could go wrong.
- Tag every finding with the scanner(s) that flagged it: `[supabase]`, `[nextjs]`, `[vercel]`.
- Deduplicate: if two or more scanners report the same underlying issue (same location or same root cause), list it once, keep the clearest wording and tag it with every scanner that flagged it. If they rated it differently, use the higher severity and say so in one short note.
- Never include a secret value in the report. Names and locations only.
- The Supabase scanner has no Low level; place its findings under the same-named sections.

End with a short "Coverage" section: the list of changed files scanned, and per scanner anything it could not check or that was out of scope for these changes. Then stop. Do not fix anything and do not offer to apply fixes unless the user asks.
