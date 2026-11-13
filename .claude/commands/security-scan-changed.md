---
description: Run the three security scanners in parallel on only the files changed on this branch versus origin/main, then merge their findings into one report
allowed-tools: Agent, Bash(git fetch origin main), Bash(git branch --show-current), Bash(git rev-parse --short HEAD), Bash(git rev-parse --verify origin/main), Bash(git diff --name-status origin/main...HEAD), Bash(git status --short --untracked-files=all)
---

Run a security scan limited to what changed on the current branch. Run it after each feature branch, before merging. This is a report-only task: do not edit, create or delete any file, and do not change any Supabase or Vercel setting.

## Step 1: find the changed files

Use only the exact read-only git commands listed in `allowed-tools`:

1. `git branch --show-current` to get the current branch. If it is `main`, stop and tell the user to switch to a feature branch (uncommitted work on `main` is not scanned). If the output is empty, HEAD is detached: get `git rev-parse --short HEAD` and call the branch "detached HEAD at <sha>", then continue.
2. `git fetch origin main` so the base is not stale. Then `git rev-parse --verify origin/main`. If the fetch fails or `origin/main` cannot be resolved, stop and tell the user. Do not fall back to a local `main`.
3. `git diff --name-status origin/main...HEAD` for committed changes since the branch diverged. Output is tab-separated, so paths with spaces are fine; if a path is wrapped in double quotes, strip them. A status of `R<number>` is a rename: the line has the old path then the new path; scan the new path and mention the old one. `D` is a deleted file.
4. `git status --short --untracked-files=all` for uncommitted work, so every untracked file is listed individually and not as a folder. In this output a path containing spaces appears in double quotes (strip them), a rename shows as `old -> new`, and ` D` or `D ` is a deletion.
5. Merge both lists into one deduplicated list of changed files with their status (added, modified, deleted, renamed). If the list is empty, report "No changes versus origin/main, nothing to scan" and stop.

Do not read env or secret files; list their names only.

## Step 2: dispatch all three scanners in parallel

In a SINGLE response, make three Agent tool calls at the same time (not one after another), one for each subagent:

1. `subagent_type: "supabase-security-scanner"`
2. `subagent_type: "nextjs-security-scanner"`
3. `subagent_type: "vercel-security-scanner"`

Give each the same prompt, with the changed-file list inserted:

"Audit only the changes on <branch> versus origin/main. Focus on these changed files and what they touch, not the whole codebase: <list with status>. Read added and modified files in full (renamed: the new path), except `.env*`, key and certificate files, which you must not read: note their names only. Follow imports or callers only as far as needed to judge the change. Deleted files cannot be read: assess what their removal could expose (for example a removed policy or auth check) and say if it cannot be verified. Report findings grouped by severity. Report only: do not change any code or settings."

Add scanner-specific guidance:
- **supabase-security-scanner:** focus on changed migrations, SQL, policies, storage config and Supabase client code. Check live database state only for tables, policies or buckets that the changed files create or modify. If nothing Supabase-related changed, say so.
- **nextjs-security-scanner:** focus on changed pages, components, Server Actions, route handlers, `proxy.ts`/middleware and data-access code, plus anything they import that handles auth or data.
- **vercel-security-scanner:** focus on changed `next.config.*`, `vercel.json`, env-related files, `.gitignore`, and any new secret-like values in the changed files or the branch's commits. Check live Vercel settings only where the change affects them. If nothing deployment-related changed, say so.

Do not wait for one to finish before starting the next. If a scanner fails or cannot run, note that in the report and continue with the others.

## Step 3: merge into one report

After all three have finished, combine their findings into a single report with these sections, in this order: **Critical**, **High**, **Medium**, **Low**. Write "None found" under an empty section. All three scanners use the same severity rubric and the same fields.

- Start with one line stating the branch and the number of changed files scanned.
- Each finding keeps its location, risk, what could go wrong, and suggested direction.
- Tag every finding with the scanner(s) that flagged it: `[supabase]`, `[nextjs]`, `[vercel]`.
- Deduplicate: if two or more scanners report the same underlying issue (same location or same root cause), list it once, keep the clearest wording and tag it with every scanner that flagged it. If they rated it differently, use the higher severity and say so in one short note.
- Never include a secret value in the report, not even partially. Names and locations only.

End with a short "Coverage" section: the list of changed files scanned, and per scanner anything it could not check or that was out of scope for these changes. Then stop. Do not fix anything and do not offer to apply fixes unless the user asks.
