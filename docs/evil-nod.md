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
