# Evil Nod branch conventions

Develop Evil Nod on `evil`. Keep `main` identical to `n8n-io/nod`'s `main`: fast-forward it from `upstream/main` only. Never commit fork changes there.

## Set up a fresh clone

With `origin` pointing to `mark3labs/evil-nod`, run these commands once per clone. Git keeps the extra remote, default push destination and conflict resolution history local.

```sh
git remote add upstream https://github.com/n8n-io/nod.git
git fetch upstream
git config --local remote.pushDefault origin
git config --local rerere.enabled true
git switch evil
```

## Choose a branch

- Start `feat/*` and `fix/*` from `evil`. Target `evil` on the fork.
- Start `sync/*` from `evil`. Merge the updated `main` there, review any reused conflict resolutions and test before merging into `evil`. Don't rebase published fork history.
- For a contribution to Nod, fetch `upstream` and start `upstream/*` from `upstream/main`, not `evil`. Push the topic branch to `origin` and target `n8n-io/nod:main` in the pull request.

## Keep patches portable

Follow the [contribution guide](../CONTRIBUTING.md). Use Conventional Commits with the `evil` scope for fork-only work, such as `feat(evil): add a settings panel`. Give a general fix its own commit with the relevant upstream scope, such as `fix(providers): handle timeouts`. That lets you cherry-pick the fix onto a clean contribution branch without bringing along fork features.

## Review upstream changes

Run `git fetch upstream` and then `pnpm evil:status` on `evil`. The report compares committed history with the cached `upstream/main`. `pnpm evil:diff` lists paths changed since the common ancestor. Renames appear as deletions and additions. Overlapping paths need review, even if Git merges them cleanly.

## Sync without publishing

1. Start on a clean `evil` with `main` not checked out in another worktree. Run `pnpm evil:sync`. It fetches upstream, creates or fast-forwards local `main` and, if needed, merges on a new `sync/<commit>` branch. It never pushes or advances `evil`.
2. If Git reports conflicts, review `git status` and any resolutions reused by Git. Stage the resolved files and run `git merge --continue`. To abandon the merge, run `git merge --abort` and `git switch evil`. The temporary branch remains; inspect it before removing it to retry the same commit.
3. Run `pnpm evil:check` after resolving conflicts. Sync runs it automatically after a successful merge. It checks for a clean tree and whitespace errors in fork changes. On a sync branch it checks that both upstream and `evil` are included. On `main` it requires exact equality with cached upstream.
4. Review `git diff evil...HEAD` and run the [project checks](src/content/docs/contribute/checks-and-tests.md) for affected files. Git checks don't run code from the incoming update.
5. After review, switch to `evil` and run `git merge --ff-only sync/<commit>` using the actual branch name. Update the fork's remote branches separately when ready.

## Prepare a contribution

Run `pnpm evil:patch provider-timeout` from the fork. This fetches upstream and creates `../nod-provider-timeout` on `upstream/provider-timeout` without switching your current branch. In that directory, implement the fix or run `git cherry-pick <commit>` for an isolated change. Review `git diff upstream/main...HEAD` and test there before submitting. Use separate runtime data, ports and disposable test schemas for concurrent checkouts.

## Rules for contributors and coding agents

Keep fork-only implementations in separate files within the existing architectural layer. Prefer existing extension points and keep edits to upstream files small. Preserve upstream safety rules and avoid unrelated formatting. Identify general fixes and commit them separately. During a sync, review both sides of conflicts rather than discarding upstream changes.

The maintenance tooling touches two upstream files: `package.json` exposes the commands and `AGENTS.md` points here. Update this inventory when adding integration points.

## GitHub automation

`evil` is the default branch. The mirror ruleset blocks updates, deletion and force pushes to `main` except for administrators. Only fast-forward the remote mirror after checking the upstream commit and reviewing the inherited push workflows on `main`.

With Actions enabled and permission to create pull requests, **Evil Nod upstream sync** checks upstream daily at 07:27 UTC. You can also run it manually on `evil`. It opens one draft PR at a time from `sync/auto-<commit>` directly at the upstream commit. It never advances `main` or merges a PR. Review the existing draft before taking another update.

Check the linked Actions run for merge conflicts and whitespace errors. The workflow checks Git objects without executing incoming code. If GitHub refuses to create the branch, use the local sync procedure instead. Run affected project checks locally, since token-created PRs may not trigger CI. Resolve conflicts on a local sync branch, not by changing the upstream mirror. Use **Create a merge commit** so Git retains the upstream history.

The fork removes the schedules from `ci.yml`, `evals.yml`, `security.yml` and `self-host-bundle.yml` on `evil`. Review those files during sync to avoid enabling upstream jobs unintentionally.
