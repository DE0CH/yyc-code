# YYC Platform — Starting Point (`AGENTS.md`)

Start here for any work on YYC's infrastructure and internal tools: the `yyc-talos` cluster, **NewsWatch** (`newswatch.yyc-internal.com`), **YYC AI** (`ai.yyc-internal.com`), **YYC Drive** (`drive.yyc-internal.com`), Cloudflare OpenTofu, Postgres HA, and supporting apps.

YYC's public codebase spans two repositories:

| Repository | Owns | Starting point |
|---|---|---|
| **`DE0CH/yyc-code`** (this repo) | `yyc-talos` cluster & Postgres HA (`news-stream/deploy/clusters/talos/`), Cloudflare OpenTofu (`news-stream/deploy/cloudflare/tofu/`), NewsWatch (`news-stream/`), `yyc-mcp` (`news-stream/mcp-edge/`), `feishu-index/`, `ai-watch/`, `labels/`, `nametags/`, `socks/`, `pg-heartbeat/`, `apps/` (Android APK Worker), `tools/yyc-apply/`, `infra/` (`seal.py`, `catalogue.sh`) | This file + [CLAUDE.md](CLAUDE.md) |
| **`DE0CH/aviary`** | YYC AI runtime (`crates/`, `app/`, `egress/`, `harness/qwen-code/`, `images/sandbox/`), YYC Drive (`drive/`), and YYC AI's deployment manifests (`yyc/`) | `DE0CH/aviary` `yyc/AGENTS.md` |

Other public companion repositories: `DE0CH/yyc-health-ios` (iOS system health WebView app for `/app/health`) and `DE0CH/mailmerge` (Mail Merge app deployed in namespace `mailmerge`).

## Where to read next

| Task | Read |
|---|---|
| Engineering, language (zh-HK), and product rules | [CLAUDE.md](CLAUDE.md) |
| Reproduce `yyc-talos`, NewsWatch, Cloudflare & apps on a separate cluster | [news-stream/deploy/REPRODUCE.md](news-stream/deploy/REPRODUCE.md) |
| Day-2 cluster, Postgres, NewsWatch, proxy/scraping, and supporting-app ops & pitfalls | [news-stream/deploy/OPERATIONS.md](news-stream/deploy/OPERATIONS.md) |
| Reproduce or operate YYC AI + YYC Drive | `DE0CH/aviary` `yyc/REPRODUCE.md`, `yyc/OPERATIONS.md`, `yyc/README.md` |
| Talos cluster architecture, `yyc-nat2`, Postgres HA/backups, node upgrades | [news-stream/deploy/clusters/talos/README.md](news-stream/deploy/clusters/talos/README.md) |
| NewsWatch deployment, workloads, quotas, Cloudflare tofu, Mail Merge | [news-stream/deploy/README.md](news-stream/deploy/README.md) |
| NewsWatch architecture & full feature reference | `news-stream/ARCHITECTURE.md`, `news-stream/README.md`, `news-stream/NAVIGATION.md` |
| Supporting apps | `feishu-index/README.md`, `ai-watch/README.md`, `labels/README.md`, `nametags/README.md`, `socks/README.md`, `pg-heartbeat/README.md`, `news-stream/mcp-edge/README.md` |
| Secret key map for all cluster Secrets | `infra/secrets.txt` (and `DE0CH/aviary` `yyc/secrets.txt` for `yyc-ai`) |

## Core rules

- **Everything here is public:** Never commit plaintext secrets, staff email addresses (`YYC_CATALOGUE_JSON`), personal account/billing/order IDs, phone numbers, or internal company notes. Cluster Secrets are Bitnami SealedSecrets (`infra/seal.py`); workflow secrets live in GitHub Actions environments; workflow logs must never print secrets or email addresses.
- **Branches and CI gate:** Never push directly to `main`. Push a branch; the merge gate (`branch.yml` / `merge.yml`) merges into `main` once all required checks pass.
- **Deploy = merge to `main`:**
  - `talos-cluster.yml` applies `news-stream/deploy/clusters/talos/` and `db/` (no prune; delete removed objects explicitly).
  - `talos-nodes.yml` performs rolling Talos upgrades (`hcloud-installer` only; singletons roll first, CNPG primaries last).
  - `yyc-apps.yml` applies `apps`, `aiwatch`, and `feishu-index` via `tools/yyc-apply` (removing objects requires `Deploy-Prune:` commit trailers).
  - `cloudflare.yml` plans and applies `news-stream/deploy/cloudflare/tofu/` on push and every 30 minutes.
  - Component workflows (`news-stream-image.yml`, `web-app.yml`, `mcp-image.yml`, `ai-watch-*.yml`, `feishu-index-image.yml`, `socks-image.yml`, `pg-heartbeat-image.yml`, `labels-worker.yml`, `nametags-*.yml`, `yyc-ai-apps.yml`) build and deploy their parts.
  - **Manual exception:** The router Worker `yyc-edge` (`news-stream/edge/`) has no deploy workflow; deploy changes with `news-stream/edge/deploy.sh`.
- **Zero-downtime deploys:** Multi-replica Deployments use `maxUnavailable: 0` (or `minAvailable: 1` with `topologySpreadConstraints`); singletons (`poller`, `wisers`, `whatsapp`, `monitor`, `transcribe`, `tiktok-videos`) use `maxSurge: 1 / maxUnavailable: 0` and hand over via Postgres advisory locks (`podlock.py`). Never run ad-hoc commands inside serving pods (they share the pod's cgroup memory limit); run one-off jobs in their own pod.
