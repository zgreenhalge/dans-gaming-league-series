---
name: pre-merge-review
description: >-
  Review the current changeset before it merges: compliance with the repo's own
  guidance, a simplify pass, then a code review. Verifies every finding, keeps the
  ones worth addressing, and lets the user decide for each whether to fix it, file
  a follow-up issue or drop it. Use when the user asks for a "pre-merge review",
  "review this before merge", "is this ready to merge", or similar.
---

# Pre-merge review

Three passes over the current changeset, one report, then the user decides.

## Ground rules

- **The changeset is the whole scope.** A finding must be about something this change
  adds, removes or alters. A problem that was already there counts only if the change
  makes it worse or depends on it.
- **Nothing is edited until the user decides.** All three passes only report, including
  the simplify pass.
- **This review never merges or opens a PR.** A clean report is not approval to merge
  (AGENTS.md, "Merging a PR requires its own live approval").

## 0. Pin down the changeset

```bash
git fetch origin main
base=$(git merge-base origin/main HEAD)
git diff --stat "$base"                    # committed, staged and unstaged
git ls-files --others --exclude-standard   # untracked files are part of it too
```

Review `git diff "$base"` plus the untracked files. If there is nothing, say so and
stop. Tell the user what is in scope (branch, commit count, files, anything
uncommitted) in a line or two.

Run all three passes before reporting. Collect candidates as you go.

## 1. Repo guidance

Read `CLAUDE.md`, `AGENTS.md`, [`docs/patterns.md`](../../../docs/patterns.md), and
the doc that owns each touched area ([`docs/README.md`](../../../docs/README.md)'s
index). Check the diff against what they say, rather than against memory of them.
Include the obligations that sit outside the diff, such as an owning doc that the
change makes stale or a missing test that the guidance calls for.

Then run the verification the guidance requires for what changed, and report each
result:

- Code: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.
- Anything under `supabase/migrations/` or `supabase/tests/database/`:
  `npm run db:test`.

A check that can't run is reported as not run, with the reason. A failure caused by
the change is a finding.

## 2. Simplify

Invoke the `simplify` skill on the same changeset, telling it to **report only and
apply nothing**. It covers reuse, simplification, efficiency and altitude. Check with
`git status` that it left the tree as it was.

## 3. Code review

Invoke the `code-review` skill at `high` (or the level the user names), without
`--fix` or `--comment`. This pass hunts for correctness bugs.

If either skill is unavailable, do that pass yourself and say so in the report.

## 4. Evaluate every candidate

Each candidate from each pass, and from any skill or subagent, is a claim to check.
Keep it only if both hold:

- **Correct.** Confirm it in the code: trace the path, read the callers, or reproduce
  it with a test or a command. A claim that can't be confirmed either way is kept only
  if it would matter when true, and is labelled unconfirmed.
- **Meaningful.** There is a concrete consequence for a user, an admin, the data or
  the next person to change this code. Taste, a rewording, or churn that trades one
  reasonable form for another is rejected.

Merge duplicates raised by more than one pass.

## 5. Report and ask

Open with the verdict and the verification results. Then list the kept findings,
numbered, most severe first, each one readable on its own:

> **1. <what is wrong, in one line>**
> - **Where:** file and symbol (not line number).
> - **Context:** what the code does here and how the change brings this about.
> - **If not addressed:** the concrete consequence, and when it would be felt.
> - **Recommendation:** fix now, follow-up issue or drop, with the reason and a rough
>   size.

Close with one line per rejected candidate and why, then ask the user to choose for
each number: **fix now**, **follow-up issue** or **drop**. Stop there.

If nothing survives, say the changeset is clean and what was checked.

## 6. Act on the decisions

- **Fix now:** make the change, rerun the verification it affects, commit and push.
- **Follow-up issue:** check the open issues for a duplicate, then create one per item
  (items may share an issue if they are one piece of work). Write it for a reader who
  wasn't here: context, consequence, suggested approach.
- **Drop:** nothing further. Don't raise it again.

Report what was fixed, the issue links, and anything that failed.
