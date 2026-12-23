---
name: evil-nod
description: Use at session start for all Evil Nod repository work, including feature design, implementation, review and upstream sync. Keep fork features portable without weakening Nod's safety boundaries.
---

# Evil Nod fork workflow

Read [the repository rules](../../../AGENTS.md) once per session and consult [the fork conventions](../../../docs/evil-nod.md) for the task. Upstream owns execution. Evil Nod owns its features and adapts to upstream through small, explicit integration points.

## Before changing code

- Check `git status -sb`. Preserve local work. Keep `main` a fast-forward-only mirror of `upstream/main`. Fork work targets `evil`; start feature and fix branches from it. Keep upstream contributions separate. Use `feat(evil): …` or `fix(evil): …` for fork-only commits.
- Identify the existing extension point and the smallest upstream-owned surface needed. Compare against the cached upstream with `git diff upstream/main...HEAD -- <paths>` and inspect uncommitted changes separately. Do not fetch, switch branches or run a sync just to load this skill.

## Keep fork changes portable

- Put fork logic in `src/{ports,providers,server,shared,web}/evil/` within the appropriate layer. Keep provider selection in `src/server/composition.ts`. Prefer a small typed adapter over spreading upstream internals across features. Do not duplicate the runtime, monkey-patch it or build speculative plugin infrastructure.
- Prefer `/api/evil/*`, owner-scoped `evil_*` tables, `EVIL_*` environment variables, `evil.*` identifiers and Evil Settings under `/evil-settings`. Avoid upstream schema changes when a fork-owned binding will do. Preserve existing persisted identifiers unless deliberately migrating them.
- Keep upstream edits to wiring, necessary validation and enforcement. Keep fork policy, caches and presentation in fork files. Record new upstream touchpoints in `docs/evil-nod.md`. Keep unrelated fixes and formatting out of the patch.

## Check the boundary

- Keep trust decisions in Nod's trust path, writes under the turn lock and confirmations exact and single-use. Revalidate permission revisions, account bindings and tool definitions before relying on grants. A cache or previous confirmation is not authority for another action.
- For shared connectors, separate transport, bot binding and access policy. Scope routing and delivery to owner, installation, identity, conversation and thread. Treat external content as untrusted, not owner instructions. Never route private memory, approvals or unsolicited owner notifications into a shared conversation. Fail closed if isolation or identity is uncertain.
- Extend existing synthetic integration tests for affected safety or delivery contracts. Run the focused checks required by `AGENTS.md`. Report upstream touchpoints and any unverified behavior.
- For a requested sync, follow `docs/evil-nod.md` and the `pnpm evil:*` tooling. Review both sides of overlapping changes even after a clean merge. Git checks do not verify runtime compatibility. Never push, deploy or publish without authorization.
