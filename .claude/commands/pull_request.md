---
description: Open (or update) the release/X.Y.Z -> main release PR, or a hotfix PR into main, then run the one code review
---

# /pull_request

Under the pipeline (root `CLAUDE.md`, top section) there are no feature PRs. This opens the two kinds that remain: the release PR (`release/X.Y.Z` → `main`) and, with `--hotfix`, a hotfix PR from a branch off `main`. `ci.yml` runs on both; that is the only CI of a release.

## Arguments

- `--hotfix`: the current branch is a hotfix branch off `main`.
- `--testing "..."`: notes for *Testing performed*.

## 1. Pre-release checks (release PR)

On the active `release/X.Y.Z` (highest unmerged `release/*` on origin):

- `package.json` and `VERSION.TXT` both equal `X.Y.Z`, and no GitHub release `vX.Y.Z` exists yet.
- `npm test` passes.
- `docs/TEST_PLAN.md` has a section for every feature commit in `git log --oneline origin/main..origin/release/X.Y.Z` that a tester can see.
- Release notes: write `docs/X.Y.Z-RELEASE-NOTES.md` (same style as the previous one in `docs/`; it becomes the GitHub release body and the in-app update notes). Commit and push it to the release branch.
- `npm audit --omit=dev`: report anything high or critical.

For a hotfix: the branch is based on `origin/main`, holds only the fix (plus its test and a patch bump of both version files), and `npm test` passes.

## 2. Open or update the PR

- Reuse an open PR with the same head and base if there is one.
- Title: `Release X.Y.Z`, or `Hotfix X.Y.Z: <summary>`.
- Body (HEREDOC; when updating, keep any `- [x]` Amr ticked):

```
## Summary
<one bullet per feature commit: "#42: ...">

## Release checklist
- [ ] CI green on this PR (tests + unpacked build)
- [ ] Amr has run docs/TEST_PLAN.md on this PR's `uex-companion-unpacked-<sha>` artifact
- [ ] /review_pr findings addressed
- [ ] package.json and VERSION.TXT are X.Y.Z; docs/X.Y.Z-RELEASE-NOTES.md written

## Testing performed
<--testing text, or "Per docs/TEST_PLAN.md.">
```

## 3. Review

Run `/review_pr <number>` and walk Amr through the findings. Fix them with commits pushed to the release (or hotfix) branch; CI re-runs on the PR.

**Never merge on your own.** Merging is the ship: `release.yml` builds, signs, tags and publishes `vX.Y.Z`, and installed apps are offered the update. Merge only when Amr says so. After a hotfix merges, merge `main` into the active release branch (bumping the release branch's version past the hotfix's if they now collide) and push.
