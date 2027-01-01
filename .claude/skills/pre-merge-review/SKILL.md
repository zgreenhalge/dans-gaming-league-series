---
name: pre-merge-review
description: >-
  Review the current changeset before it merges: compliance with the repo's own
  guidance, a simplify pass, then a code review. Verifies every finding, fixes the
  ones worth addressing, and asks the user about those that would change the
  approach or behavior. Use when the user asks for a "pre-merge review", "review
  this before merge", "is this ready to merge", or similar.
---

# Pre-merge review

The aim is work that is high quality and in line with the rest of the codebase.

## Ground rules

- **The changeset is the whole scope.** A finding must be about something this change
  adds, removes or alters. A problem that was already there counts only if the change
  makes it worse or depends on it.
- **Evaluate before editing.** Run all three passes, then evaluate what they raise.
  Edit nothing until then.
- **This review never merges or opens a PR.** A clean report is not approval to merge
  (AGENTS.md, "Merging a PR requires its own live approval").

## Pin down the changeset

```bash
git fetch origin main
base=$(git merge-base origin/main HEAD)
git log --oneline "$base"..HEAD            # commits
git diff --stat "$base"                    # committed, staged and unstaged
git ls-files --others --exclude-standard   # untracked files are part of it too
git status --porcelain                     # anything here is uncommitted work
```

The changeset is `git diff "$base"` plus the untracked files. If it is empty, say so
and stop. Tell the user what is in scope (branch, commit count, files, anything
uncommitted) in a line or two.

Each pass raises **candidates**. A candidate that survives evaluation is a
**finding**.

## Pass 1: repo guidance

Read `CLAUDE.md`, `AGENTS.md`, [`docs/patterns.md`](../../../docs/patterns.md), and
the doc that owns each touched area ([`docs/README.md`](../../../docs/README.md)'s
index). Check the diff against what they say, rather than against memory of them.
Include the obligations that sit outside the diff, such as an owning doc that the
change makes stale or a missing test that the guidance calls for.

Then run the verification for what changed, and report each result:

- Code: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.
- Anything under `supabase/migrations/` or `supabase/tests/database/`:
  `npm run db:test`.

A check that can't run is reported as not run, with the reason. A failure caused by
the change is a candidate.

## Passes 2 and 3: simplify and code review

Give each skill the scope explicitly: the `base` commit, the working tree, and the
untracked files by name. Its own idea of "the current diff" may leave some out.

- **Pass 2:** invoke the `simplify` skill, telling it to **report only and apply
  nothing**. It covers reuse, simplification, efficiency and altitude.
- **Pass 3:** invoke the `code-review` skill at `high` (or the level the user names),
  without `--fix` or `--comment`. It hunts for correctness bugs.

Take this snapshot before pass 2 and again after pass 3:

```bash
{ git diff "$base"; git ls-files -z --others --exclude-standard | xargs -0r cat; } | git hash-object --stdin
```

If it differs, a pass edited the tree: find the edit, undo that edit alone, and treat
it as a candidate.

If either skill is unavailable, do that pass yourself and say so in the report.

## Evaluate every candidate

Each candidate, including any from a subagent, is a claim to check. Keep it only if
both hold:

- **Correct.** Confirm it in the code: trace the path, read the callers, or reproduce
  it with a test or a command. A claim that can't be confirmed either way is kept only
  if it would matter when true, and is labelled unconfirmed.
- **Meaningful.** There is a concrete consequence for a user, an admin, the data or
  the next person to change this code. Taste, a rewording, or churn that trades one
  reasonable form for another is rejected.

Merge duplicates. Then sort the findings:

- **Fix** is the default, whichever pass raised it. Fixing a bug so the code does what
  it was meant to do is a fix, not a behavior change.
- **Ask** when any of these is true:
  - The fix means a major change in approach: a different design, data model or
    structure than the change chose.
  - The fix means a major change in behavior: what a user or admin sees or can do,
    beyond making the change work as it intends.
  - The finding is unconfirmed.
  - It is a follow-up that the change creates but doesn't need to include.

## Fix

Make every fix, then rerun the verification from pass 1. A fix that turns out to need
a major change moves to **ask**.

Commit in logical groups and push. If there was uncommitted work when the review
started, ask before committing, so unfinished work doesn't go out with the fixes.

## Report and ask

Open with the verdict:

- **Ready:** checks pass and nothing is left to decide.
- **Ready once you decide:** checks pass and findings need the user's call.
- **Not ready:** a check fails or didn't run, or a confirmed bug is unfixed.

Then give the verification results, and:

- **Fixed:** one line each, what was wrong and what changed, plus the commits.
- **Needs your call:** numbered, most severe first, each one readable on its own:

  > **1. <what is wrong, in one line>**
  > - **Where:** file and symbol (not line number).
  > - **Context:** what the code does here and how the change brings this about.
  > - **If not addressed:** the concrete consequence, and when it would be felt.
  > - **Recommendation:** what to do, why, and a rough size.

- **Rejected:** one line per candidate and why.

For each numbered item, ask the user to choose **fix now**, **follow-up issue** or
**drop**, and stop there.

## Act on the decisions

- **Fix now:** as in **Fix** above.
- **Follow-up issue:** check the open issues for a duplicate, then create one per item
  (items may share an issue if they are one piece of work). Write it for a reader who
  wasn't here: context, consequence, suggested approach.
- **Drop:** nothing further. Don't raise it again.

Report what this round changed, the issue links, and anything that failed.
