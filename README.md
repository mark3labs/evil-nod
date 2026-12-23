# ![Evil Nod](docs/src/assets/readme/evil-nod.svg)

**Evil Nod** is a self-hosted fork of [Nod by n8n](https://github.com/n8n-io/nod). Give your personal AI agent a browser and workspace on your own server. Ask it to prepare a meeting brief, draft a reply or watch a page for price changes. You choose the model and [set the rules for approvals](docs/src/content/docs/trust/approvals.mdx).

## Install with Docker Compose

Use a Linux AMD64 or ARM64 host with Docker Engine 25+, Compose v2, OpenSSL and curl. The [Compose file](deployment/evil/compose.yaml) pulls prebuilt images from GHCR. No checkout or local build is needed.

For `latest`, use the `evil` branch below. To pin a [release](https://github.com/mark3labs/evil-nod/releases), change `ref` to its Git tag, for example `evil-v1.2.3`.

```sh
mkdir evil-nod && cd evil-nod
ref=evil
base=https://raw.githubusercontent.com/mark3labs/evil-nod/$ref/deployment
curl -fsSLo compose.yaml "$base/evil/compose.yaml"
curl -fsSLo setup.sh "$base/self-host/setup.sh"
curl -fsSLo .env.example "$base/self-host/.env.example"
```

Review [setup.sh](deployment/self-host/setup.sh), then run it to generate `.env`:

```sh
sh setup.sh
```

For a pinned release, set `NOD_IMAGE_TAG=1.2.3` in `.env` (omit the `evil-v` prefix). Otherwise, leave it unset for `latest`.

Use these commands instead of the build command printed by setup:

```sh
docker compose pull
docker compose up -d --no-build --wait
```

Open <http://localhost:4310> and sign in with `NOD_AUTH_TOKEN` from `.env`. For a remote server, use an SSH tunnel. Keep `.env` private and backed up. Losing the vault key can make saved credentials unreadable.

[Upstream documentation](https://nod.n8n.io/docs/) · [Fork conventions](docs/evil-nod.md) · [Apache 2.0 license](LICENSE)
