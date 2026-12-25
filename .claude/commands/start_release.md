---
description: Open the next release/X.Y.Z branch off main and bump package.json and VERSION.TXT (major|minor|patch)
---

# /start_release

Open the next integration branch (root `CLAUDE.md` → *Releases*). It bumps the version in **both** `package.json` and `VERSION.TXT` (`test/release.test.js` fails if they differ, and `release.yml` refuses to publish), commits that, and pushes the branch.

## Argument

`$ARGUMENTS`: exactly one of `major`, `minor`, `patch`. Otherwise abort with *"/start_release requires one of: major, minor, patch"*.

## Procedure

Stop at the first failure.

1. **Read the version.** `VERSION.TXT` on `origin/main`, trimmed, must be `X.Y.Z` and equal `package.json`'s `version`.
2. **Compute** `NEW_VERSION` (`major` → `(X+1).0.0`, `minor` → `X.(Y+1).0`, `patch` → `X.Y.(Z+1)`) and `NEW_BRANCH = release/NEW_VERSION`.
3. **Preconditions.**
   - `git fetch origin main`, clean working tree.
   - `NEW_BRANCH` exists neither locally nor on origin (`git ls-remote --heads origin NEW_BRANCH`).
   - A GitHub release for `vX.Y.Z` (the current version) exists (`gh api repos/Osiris-DevWorks/uex-companion/releases/tags/vX.Y.Z`). If not, the current version has not shipped yet; ask Amr before opening a newer one.
   - List any unmerged `release/*` on origin. If one exists, tell Amr and ask before opening a second.
4. **Create** `git checkout -b NEW_BRANCH origin/main`.
5. **Bump** `npm version NEW_VERSION --no-git-tag-version` (updates `package.json` and `package-lock.json`), then write `NEW_VERSION` plus one newline to `VERSION.TXT`.
6. **Reset the test plan.** In `docs/TEST_PLAN.md`, delete every feature section below the `<!-- Feature sections go below this line -->` marker, keeping the *Every release* section.
7. **Check** `npm test`.
8. **Commit** `package.json`, `package-lock.json`, `VERSION.TXT`, `docs/TEST_PLAN.md` as `Bump version to NEW_VERSION`, and push: `git push -u origin NEW_BRANCH`. No workflow runs on this push.
9. **Report** the branch, the old → new version, and the scope rule: a patch branch takes bug fixes and polish only; feature work waits for a minor.

Never tag: `release.yml` tags when the release PR merges.
