# Evil Nod branch conventions

Develop Evil Nod on `evil`. Keep `main` identical to `n8n-io/nod`'s `main`: fast-forward it from `upstream/main` only. Never commit fork changes there.

## Evil Settings

Select **Evil Settings** below **Settings** in the sidebar, or open `/evil-settings`. **General** shows the fork build and links to the source and release notes. Published images show the release version or a short commit ID. A build without version metadata shows **Local build**. Close the dialog to return to your previous workspace.

### API secrets

[API secrets](src/content/docs/trust/vault.mdx#api-secrets-in-evil-nod) live in Settings → Vault. The owner-only `/api/evil/secrets` routes use `evil_api_secrets` and `evil_api_secret_history`. Vault key checks and rotation cover the encrypted values. The Vault page mounts the fork editor. The agent port, runtime tools, Pi trace filtering and thread fence expose `secret_request` in private Nod chats, tasks and unattended runs. Composition wires the HTTPS provider and approval executor. The permission catalog binds each method to the saved secret version. Trust requires exact confirmation or a matching automatic grant in the current context. Unattended calls without a grant fail closed. Action presentation includes the method and JSON body, and the executor checks the approved secret version before use.

### Permission storage

Use **Evil Settings → Permissions** for defaults, **Apps** for account and tool overrides and **History** to review recent policy decisions. See [App permissions](src/content/docs/trust/approvals.mdx#evil-nod-app-permissions). The owner-authenticated `/api/evil/permissions` endpoint stores preferences. A matching auto-approval bypasses the model trust review for that verified account binding and tool definition, while still revalidating the permission revision and account binding before execution.

`GET` returns the settings, revision, cached catalog and recent decisions. `POST /api/evil/permissions/refresh` requests updated tool definitions without granting access. `PUT` replaces the settings using that revision (`null` for the first save). A stale save returns HTTP 409. Reload before editing again. Saving the default settings resets overrides without making old revisions valid again.

The resolver checks the execution context, then the tool, account and global policy. An inherited auto-approval applies only to tools explicitly included for that account binding and tool definition. A new tool or changed binding does not inherit that grant. Scheduled and background work default to standard behavior.

`access.ts` serves `/evil-settings/builtins`. **Built-in tools** stores group and operation overrides in the same revision, independent of app defaults. `src/server/evil/builtins.ts` maps runtime calls and reviewed actions to the shared catalog. `composition.ts`, `thread.ts` and the agent port wire the checks into the runtime guard in `runtime/index.ts` and browser steps in `runtime/tools.ts`. `trust.ts` checks eligible built-in grants as operation-specific owner rules without calling the review model, revalidates the permission revision under the turn lock, applies confirmation requirements and binds pending confirmations to the permission revision. `composition.ts` starts personal Chrome and computer actions under the permission revision lock after admission and passes the same check to `integrations.ts` for local files. The agent port carries the check to browser dispatch in `runtime/tools.ts`. `turn-manage.ts`, `approvals.ts` and `tasks.ts` pass the revision check to the settings, schedule or task model transaction.

### Bot collaboration

`GET /api/evil/collaboration` returns the owner's revision, directional rules and event history. `PUT` replaces the rules using that revision (`null` on first save). Reload after HTTP 409. Messages and native tasks default to **Ask** independently. Only **Automatic** allows a bot to initiate that kind of collaboration without asking. Both bots must be active and belong to the owner.

`composition.ts` initializes storage and exposes rules to the bot list. Runtime prompt, tools and reporting distinguish notes from assignments. `tasks.ts` records both assistant messages and the event in one locked transaction. `thread.ts` handles stop, provenance and retry fencing. `history.ts` marks peer messages as untrusted in search results and surrounding messages; `owner-instructions.ts` anchors trust to the originating chat. Bot settings, bot chat and chat rows mount the fork UI. The originating owner message groups the exchange. Each group allows up to 20 events across all bot pairs and both kinds of collaboration.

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

The maintenance tooling uses `package.json` for commands. `AGENTS.md` directs agents to the [fork skill](../.agents/skills/evil-nod/SKILL.md) at session start. Keep this inventory of upstream integration points current:

- **Workspace video:** `Dockerfile.workspace` installs Rust and the offline FFrames renderer from `src/providers/evil/fframes`. `desktop/scripts/runtime-inputs.mjs` tracks its build inputs. `src/runtime/skills/fframes-video` supplies the on-demand skill.
- **Settings and navigation:** `src/server/access.ts`, `src/web/app.tsx` and `src/web/components/bots.tsx` expose Evil Settings.
- **App permissions:** `src/server/integrations.ts` and `src/server/discovered-connections.ts` supply tool definitions and account bindings. `src/server/composition.ts` wires policy into execution. `src/server/trust.ts` and `src/server/approvals.ts` enforce decisions and confirmation checks.
- **Approval links:** `src/server/app.ts`, `src/shared/contracts.ts` and `src/web/components/action-card.tsx` carry the permission target from a pending approval to Evil Settings.
- **Computer navigation:** Select **Computer** in the sidebar or open `/evil/computer`. In chat, **Watch live** opens the selected task beside the conversation on wide screens or in the full view on smaller screens. Closing the viewer never stops the task. Use the original chat message for approvals and browser handoffs. `src/web/workspace.tsx`, `pages/chat/index.tsx`, `pages/chat/working.tsx`, `components/bots.tsx`, `components/page-title.tsx` and `lib/navigation.ts` mount the viewer and keep selection out of the route. `src/server/access.ts` and `desktop/main/app-links.mjs` admit the page. `desktop/main/main.mjs`, `src/web/app.tsx` and `src/web/lib/api.ts` exclude Computer from screenshots, page tracking and observer request diagnostics.
- **Computer screen:** `src/server/app.ts` registers `GET /api/evil/computer/screen?threadId=…`. Add `taskId` for a task with its own browser session or `botId` for a named Nod’s chat. The viewer follows the existing authenticated activity and refresh events on `/api/events` unless pinned to one selection. Only active work with a matching browser event can return a live PNG. Credential entry and owner handoff block observation. The server checks the binding again after capture and never substitutes another browser or a saved frame.
- **Computer activity:** `src/server/app.ts` registers `GET /api/evil/computer` for the active thread and optional task. Open **Terminal** to see highlighted shell commands, timing and exit status. Expand **Output** to read the recorded result. In **Activity**, expand **Arguments** to inspect selected tool inputs as JSON. Each call has one row that updates when it finishes. The timeline shows up to 100 recent entries.
- **Computer details:** `src/runtime/index.ts` attaches the tool name and selected, redacted arguments to new start events through `src/shared/execution.ts`. Older calls may show only a category. The viewer reuses saved command records. It omits arbitrary tool results, browser form text and app payloads. Redaction is best effort. Commands, output, paths and searches can contain private information.

- **API secret storage:** `src/server/vault.ts` checks the Vault key even when API secrets are the only encrypted data. `src/server/vault-rotate.ts` rotates their ciphertext without changing versions. The owner-only `/api/evil/secrets` routes require the current version to edit, delete or reveal a value. Changing the HTTPS origin or header requires entering the value again. Each GET needs separate owner approval. History records attempts, not proof of delivery.
- **Shared messaging:** `src/server/composition.ts` registers Socket Mode, the connector API and the gateway worker. `src/server/thread.ts` reserves gateway event turns, records bounded gateway errors and fences delivery without entering owner chat. The gateway reserves the nil UUID for Nod (Primary). Composition maps it to a null turn bot ID, keeping the separate gateway session. Trust and recovery match that same target. The connector policy defaults existing installations to owner rules. `src/server/trust.ts` checks automatic replies against the active gateway event or evaluates owner rules. The thread worker resumes saved, unsent replies on startup and defers delivery during transport outages. Once an attempt starts, it never resends automatically. `src/ports/agent.ts`, `src/runtime/index.ts` and `src/providers/pi/index.ts` isolate shared sessions. Explicit per-channel search exposes only `web_search` and rechecks membership and the saved policy before each query. Opt-in Slack owner DMs use the same gateway delivery path. Slack verifies the linked one-to-one destination before private context loads and again before posting. The thread worker passes the selected chat context to `src/server/evil/private-dm.ts` for an ephemeral, read-only turn. It never submits Slack content as an owner message. `src/server/integration-result.ts` stages permitted downloads for both normal and private DM turns. `src/server/vault-rotate.ts` rotates connector secrets. `src/server/access.ts` admits the settings page, not an unauthenticated API. See [Slack messaging](src/content/docs/use/channels.mdx#slack-messaging-in-evil-nod).

## GitHub automation

`evil` is the default branch. The mirror ruleset blocks updates, deletion and force pushes to `main` except for administrators. Only fast-forward the remote mirror after checking the upstream commit and reviewing the inherited push workflows on `main`.

The fork skips **Windows startup and responsiveness** in `.github/workflows/ci.yml` because its Windows runner cannot create the WSL 2 virtual machine. The Windows installer and container checks keep their existing triggers.

With Actions enabled and permission to create pull requests, **Evil Nod upstream sync** checks upstream daily at 07:27 UTC. You can also run it manually on `evil`. It opens one draft PR at a time from `sync/auto-<commit>`, merging the upstream commit onto `evil` while keeping `evil`'s `.github/workflows/` intact and listing any skipped upstream workflow files in the PR body. It never advances `main` or merges a PR. Review the existing draft before taking another update.

Check the linked Actions run for merge conflicts and whitespace errors. The write-enabled job only inspects Git objects. It calls **Evil Nod sync CI** directly because automation-created PRs may not trigger normal PR workflows. A separate read-only runner checks out the PR merge result, checks Compose drift, formatting, app contracts, types, lint and UI, then builds and runs the full application test suite with disposable PostgreSQL and Chromium. Manual `sync/*` PRs into `evil` run the same checks. Verify that the tested merge still matches the current PR before merging. If GitHub refuses to create the branch, use the local sync procedure instead. Resolve conflicts on a local sync branch, not by changing the upstream mirror. Use **Create a merge commit** so Git retains the upstream history.

Evil Nod uses its own Blacksmith account for CI runners. Inherited desktop releases, self-host draft publishing, Git notes cleanup and Cloudflare deployment are restricted to the upstream repository in these workflows. The pristine `main` mirror still runs upstream workflow definitions on pushes. Manual evals require separate model credentials and can incur charges.

The fork removes the schedules from `ci.yml`, `evals.yml`, `security.yml` and `self-host-bundle.yml` on `evil`. Review those files during sync to avoid enabling upstream jobs unintentionally.

## Run with Docker Compose

Use the [pull-only Compose file](../deployment/evil/compose.yaml) on a Linux AMD64 or ARM64 host with Docker Engine 25 or later, Compose v2 and OpenSSL. No checkout or local build is needed. In a new directory, download the files and review the setup script before running it:

```sh
base=https://raw.githubusercontent.com/mark3labs/evil-nod/evil/deployment
curl -fsSLo compose.yaml "$base/evil/compose.yaml"
curl -fsSLo setup.sh "$base/self-host/setup.sh"
curl -fsSLo .env.example "$base/self-host/.env.example"
```

```sh
sh setup.sh
docker compose pull
docker compose up -d --no-build --wait
```

Use the commands above instead of the source build suggested by `setup.sh`. Open `http://localhost:4310` and sign in with `NOD_AUTH_TOKEN` from `.env`. Keep `.env` private and backed up. Losing the vault key can make stored credentials unreadable.

For Dokploy, import the Compose file, supply the generated `.env` securely and use the existing HTTPS proxy for `server` on port 4310. Set `NOD_PUBLIC_URL` to the external HTTPS origin. Give only the proxy and server a shared ingress network. Never expose the runtime proxy. This variant omits the bundled Caddy profile.

For upgrades, back up the data and keep the same project name, volume names and secrets. Set `NOD_IMAGE_TAG` in `.env` to the full published Git commit for a repeatable deployment, or leave it unset for `latest`. Use the matching Compose file and repeat the pull and up commands. Compare volume mappings and network settings before migrating an existing custom stack.

### Publish images

Run **Evil Nod images** on `evil` in GitHub Actions. By default it builds and tests without publishing. Select **Publish** to push the server, browser, workspace and runtime packages to `ghcr.io/mark3labs/evil-nod-<service>`. Each native runner pushes its architecture tag after its stack passes. Only after both pass does the workflow publish multi-platform commit and `latest` tags. Docker Bake caches intermediate layers per service and architecture in GitHub Actions and imports inline cache metadata from the last published images. A cache miss still builds from source.

After an upstream Compose change, run `node scripts/evil/compose.mjs` with the repository dependencies installed and review the generated diff. The runtime image packages the restricted Docker proxy so users don't need a host copy of the script.

### Release a stable version

Version Evil Nod independently of upstream desktop releases. Choose the next higher `MAJOR.MINOR.PATCH`: bump major for incompatible changes, minor for compatible features and patch for fixes. Tag a reviewed commit on `evil` with `evil-v` followed by the version. For example, when authorized to publish:

```sh
git switch evil
git pull --ff-only origin evil
git tag -a evil-v1.2.3 -m 'Evil Nod 1.2.3'
git push origin refs/tags/evil-v1.2.3
```

The tag push starts one build and publication run. On each architecture the workflow checks a fresh install and an upgrade from the latest stable Evil Nod release. It saves a synthetic account preference, replaces the containers without deleting volumes, checks the default permissions and verifies that a saved policy survives server recreation. These checks use disposable Compose projects. The workflow rejects malformed versions and commits outside `evil` history. Both platforms must pass before publishing `1.2.3`, the commit SHA and `latest`. GitHub then creates the release with generated notes. Use the matching Git tag for the Compose file and `NOD_IMAGE_TAG=1.2.3` for images. Never move or reuse release tags. Publishing an older version would move `latest` backwards.
