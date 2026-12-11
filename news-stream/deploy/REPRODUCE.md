# Reproducing `yyc-talos`, NewsWatch, and Supporting Apps on a Separate Cluster

All code, Dockerfiles, Kubernetes manifests, Talos patches, and OpenTofu definitions for `yyc-talos`, NewsWatch (`newswatch.yyc-internal.com`), `yyc-mcp`, `feishu-index`, `ai-watch`, `labels`, `nametags`, and `mailmerge` live in this public repository (`DE0CH/yyc-code`).

To reproduce **YYC AI + YYC Drive** on top of this cluster, follow **`DE0CH/aviary` `yyc/REPRODUCE.md`** after finishing steps 1–6 below.

---

## 1. External accounts & resource inventory

### Core infrastructure (required for cluster + NewsWatch)

| Service | Resources to create |
|---|---|
| **Hetzner Cloud** (or equivalent IaaS) | One project, one private network (`10.0.0.0/16`), firewalls (`yyc-talos`: ICMP + UDP `51820` KubeSpan only), placement groups (`yyc-talos-control`, `yyc-talos-workers`), and sufficient account-wide shared vCPU + primary IP quotas. See `clusters/talos/README.md` for node sizing (`cp1..3` ARM, `w1..3` ARM, `news` x86, `db1..3` 16 GB). |
| **Object Storage (S3-compatible)** | Private buckets (e.g. Hetzner Object Storage `fsn1`):<br>- `yyc-pg-pitr` (CNPG continuous WAL + base backups)<br>- `yyc-pg-backups` (Object Lock compliance 30 days, versioned — set Object Lock **at bucket creation**; daily `pg_dump`)<br>- `yyc-talos-etcd` (hourly Talos etcd snapshots)<br>- `yyc-tiktok-videos` (archived TikTok videos passing stage-1 screen)<br>Plus for YYC AI (`DE0CH/aviary`): `yyc-ai-files` (JuiceFS) and `yyc-ai-magpie` (blobs). |
| **Cloudflare account** | One domain/zone, Zero Trust Free (Access), Cloudflare for SaaS (optional, only if aliasing another domain), Workers Paid (for `yyc-web`, `yyc-edge`, `yyc-drive`, `yyc-labels`, `yyc-nametags`, `yyc-ai-apps`, Hyperdrive `yyc-pg`, Durable Objects), and R2 buckets:<br>- `yyc-tofu-state` (OpenTofu state backend)<br>- `yyc-pg-offsite` (off-site Postgres backup mirror, with 14-day R2 bucket lock)<br>- `yyc-ai-apps` (optional, Android APK hosting with 1-day lifecycle rule on prefix `pending/`). |
| **OpenRouter** | Dedicated API keys per service (`yyc-stream` for NewsWatch scoring/reports, `yyc-chat` for YYC AI, `yyc-aiwatch` for AI Watch, `yyc-feishu-index` for Feishu embeddings, `yyc-nametags` for registration duplicate checks) plus a management key (`OPENROUTER_MANAGEMENT_KEY`) for the monitor's credit card. |
| **Container registry** | Public or private OCI registry (e.g. GHCR) for images built from this repository: `yyc-news-stream`, `yyc-mcp`, `yyc-ai-watch`, `yyc-feishu-index`, `yyc-socks`, `yyc-pg-heartbeat` (rebuild from Dockerfiles; `ghcr.io/de0ch/yyc-news-stream` is private). |

### Optional / NewsWatch full-parity providers

NewsWatch runs without these (missing sources degrade gracefully), but full source coverage uses:
- **Residential proxy (IPRoyal or equivalent):** One shared residential sub-user (`RESI_PROXY`, bare login without country/session suffixes — `resi.py` appends HK/GB/US exit & sticky session per request) for blocked news sites, Facebook, forums, Reuters, Bloomberg, and archive.today.
- **Dedicated ISP proxy (`ISP_PROXY`):** One dedicated Hong Kong static residential IP for YouTube, Instagram/Threads primary reads, and archive.today lookups/submissions (keeps high-bandwidth YouTube audio off metered residential traffic).
- **TikHub (`TIKHUB_API`):** Paid balance for keyword searches and account watches on TikTok, X, YouTube, Reddit, Threads, and Instagram hashtags.
- **AnyAPI (`ANYAPI_API_KEY`):** Optional Facebook search and YYC AI `anyapi_*` tools.
- **Exa (`EXA_API_KEY`):** Web search & fetch for NewsWatch tools and YYC AI.
- **Captcha solvers:** CapSolver (`CAPSOLVER_API`, DataDome slider for Reuters) and 2Captcha (`TWOCAPTCHA_API`, archive.today reCAPTCHA & WiseSearch login).
- **WiseSearch (`wisers`):** Dedicated WisersOne account (single active session held by Deployment `wisers`).
- **Notifications:** Discord webhook (`DISCORD_WEBHOOK`) for alerts, a Telegram BotFather bot (`TELEGRAM_BOT_TOKEN`) + private channels (`streams.json` `telegram_chat`), and an optional WhatsApp linked device (`whatsapp/gateway.js` via Baileys).
- **Supporting apps:** Google Cloud OAuth client + Microsoft Entra ID app (Cloudflare Access IdPs), Feishu China custom app (`FEISHU_APP_ID/_SECRET`, `FEISHU_FOLDER_TOKEN` for `feishu-index`), and Cloudflare Turnstile token (for `nametags` public registration).

---

## 2. Step-by-step cluster bootstrap (`yyc-talos`)

The helper CLI `yyc-talos` in `DE0CH/jarvis4` (`session-image/tools/src/yyc_talos.rs`) wraps `talosctl`/`kubectl`/`helm` and uses `session-secret`. On a standalone machine without Jarvis 4, read `news-stream/deploy/clusters/talos/yyc-talos.toml` for the exact patch lists, chart versions, and node roles, and run `talosctl`, `kubectl`, and `helm` directly.

### Step 1: Talos OS snapshots (critical: use `hcloud-installer`)

Create Hetzner snapshots from Talos Image Factory using **`hcloud-installer`** (never the generic `installer`):
- On arm64 (`cax*`), nodes boot a UKI that embeds the kernel command line; the generic `installer` omits `talos.platform=hcloud` and `net.ifnames=0`, causing nodes to boot as platform `metal` with `enp*` interfaces and no network.
- Record your new arm64 and x86 snapshot IDs (replacing `451879029` / `451879019` in `clusters/talos/README.md`).

### Step 2: NAT & jump host (`yyc-nat2`)

Workers are provisioned **without public IPs** (`--without-ipv4 --without-ipv6`) to conserve Hetzner primary-IP quotas; all private-network IPv4 egress routes through one NAT + jump box (`clusters/talos/nat/nat2.yaml`):
1. Create a Debian server (e.g. `cax11`, `fsn1`) with **public IPv4 enabled**, no IPv6, user-data `nat/nat2.yaml`, firewall `yyc-talos`, attached to network `yyc` at `10.0.0.29` before first boot.
2. Over SSH, write `/etc/wireguard/warp0.conf` (a registered Cloudflare WARP key, `MTU = 1280`, `Table = off`, `PostUp` marking `fwmark 0x51 -> table 51`, `Endpoint = 162.159.192.1:2408`) and start `wg-quick@warp0`.
   - `nat2.yaml` routes Cloudflare tunnel edge traffic (`nftables` set `direct`) over the box's own public IPv4 so sites stay up when WARP drops, and sends all other outbound IPv4 through `warp0` (because many news sites block Hetzner datacenter IPv4 ranges).
3. Assign the Hetzner alias IP `10.0.0.30` to `yyc-nat2` and restart `yyc-jump-alias` (never pre-configure `10.0.0.30` before assignment).
4. Add private network route `0.0.0.0/0 -> 10.0.0.29`.

### Step 3: Control plane & worker nodes

1. Generate Talos machine secrets (`talosctl gen secrets -o secrets.yaml`) and keep them in your secret manager (`YYC_TALOS_SECRETS`).
2. Register one Cloudflare WARP key per control node (`clusters/talos/warp-register.py`), render machine configs for `cp1..3` (`10.0.0.21..23`, IPv6-only + network `yyc`, `patches/controlplane.yaml` + `patches/common.yaml` + `patches/eth0-dhcp.yaml`), create the servers, attach to network `yyc` before power-on, and bootstrap etcd on `cp1`.
   - Update `patches/controlplane.yaml`'s `KubeAuthenticationConfig` OIDC issuer/subject rules if deploying from your own GitHub repository fork.
3. Create private worker pools (no public IPs, `patches/private.yaml`, DNS `10.0.0.30` and `10.0.0.29`):
   - `pool=apps` (`w1..3`, ARM `cax21`, `yyc.hetzner/network=yyc`) for YYC AI and `magpie-pg`.
   - `pool=news` (`news*`, x86 `cx23`, `node-patches/news.yaml`) — size the pool with at least **2 GiB contiguous free RAM on one node** so the NewsWatch `poller` singleton (`maxUnavailable: 0`) can roll over cleanly.
   - `pool=db` (`db1..3`, 16 GB `cpx42`, `node-patches/db.yaml`, taint `dedicated=db`) for the 3-node synchronous `pg` cluster.

### Step 4: Core Helm add-ons & cluster manifests

Install the add-ons pinned in `clusters/talos/yyc-talos.toml` using the values under `clusters/talos/addons/`:
1. Cilium (VXLAN mode, MTU 1320, kube-proxy kept)
2. Hetzner Cloud Controller Manager (`hcloud-ccm`) & CSI driver (`StorageClass yyc-block`)
3. Bitnami Sealed Secrets controller (`keyrenewperiod: "0"` so the committed cert does not rotate unexpectedly)
4. `cert-manager`
5. CloudNativePG operator + Barman Cloud plugin
6. JuiceFS CSI driver (needed for YYC AI / YYC Drive)

Then fetch your new cluster's Sealed Secrets public certificate:
```bash
kubectl get --raw /api/v1/namespaces/kube-system/services/sealed-secrets-controller:http/proxy/v1/cert.pem \
  > infra/sealed-secrets-talos.pem
```

### Step 5: Generate & seal Secrets

1. Create your staff allowlist `YYC_CATALOGUE_JSON` (`{"users": [...], "admins": [...]}`) and keep it outside git.
2. Export every store key listed in `infra/secrets.txt` for the `@talos` / `talos-ops` / `db` / `feishu-index` entries (using your own newly created accounts, DB passwords, S3 credentials, and Cloudflare tunnel tokens).
3. Seal all manifests for the new cluster:
   ```bash
   python3 infra/seal.py --cert infra/sealed-secrets-talos.pem --all
   ```
   (Or replace `sealed/` references with plain Kubernetes Secrets matching `infra/secrets.txt`.)

### Step 6: Clean-slate Postgres (`pg` and `magpie-pg`)

**Important migration artifact in git:** `news-stream/deploy/clusters/talos/pg/pg.yaml` currently contains `bootstrap: pg_basebackup: {source: pg-k3s}` from the historical k3s → Talos migration. On a fresh cluster:
1. Replace `bootstrap:` in `clusters/talos/pg/pg.yaml` with standard `initdb:` (and remove the `pg-k3s` externalCluster entry).
2. Update `barmanObjectName` / S3 endpoints in `db/barman-store.yaml` and `pg/barman-store.yaml` to point at your own buckets (`yyc-pg-pitr`, `yyc-pg-backups`).
3. Apply cluster manifests and databases:
   ```bash
   kubectl apply -k news-stream/deploy/clusters/talos
   kubectl apply -k news-stream/deploy/clusters/talos/db
   kubectl apply -k news-stream/deploy/clusters/talos/pg
   ```
4. Once `pg` is healthy, create the application databases (`app`, `aiwatch`, `mcp`, `hermit`, `egress`, `tools`, `jfs_yyc_ai`, `feishu_index`) owned by their respective roles, install `pg_trgm` and `vector` extensions where required (`app`, `feishu_index`, and `magpie` on `magpie-pg`), and run these **required one-time SQL grants/tuning** as `postgres` on database `app` (CloudNativePG managed roles do not reconcile these):
   ```sql
   -- Allow CloudNativePG's metrics exporter to query database `app`
   GRANT CONNECT ON DATABASE app TO cnpg_metrics_exporter;

   -- Read-only safety & query timeouts for edge/API readers
   ALTER ROLE yyc_edge SET default_transaction_read_only = on;
   ALTER ROLE yyc_edge SET statement_timeout = '30s';
   ALTER ROLE yyc_readonly SET default_transaction_read_only = on;
   ALTER ROLE yyc_readonly SET statement_timeout = '30s';

   -- Prevent planner from scanning TOASTed tsvectors instead of using BitmapAnd(posts_words, posts_day)
   ALTER FUNCTION ts_match_vq(tsvector, tsquery) COST 100;
   ```
5. Note on `node-postgres` TLS: Node.js services (`yyc-mcp`, `egress`, `tools`, `whatsapp`) require `sslmode=no-verify` (or `uselibpqcompat=true` in code) against CNPG's self-signed CA; Python/Rust clients use `sslmode=require`.

### Step 7: Cloudflare setup & OpenTofu

1. **One-time Cloudflare dashboard steps (not managed by OpenTofu):**
   - Register/onboard your domain zone on your Cloudflare account.
   - Enable Zero Trust (Free), Workers Paid, and (if aliasing legacy hostnames) Cloudflare for SaaS.
   - Create R2 buckets: `yyc-tofu-state`, `yyc-pg-offsite` (set a 14-day bucket lock rule), and optionally `yyc-ai-apps` (set a 1-day lifecycle expiration rule on `pending/`).
2. **Customize and apply OpenTofu (`news-stream/deploy/cloudflare/tofu/`):**
   - Update zone name (`yyc-internal.com`), team domain (`yyc-hk`), R2 bucket names, and remove `saas.tf` custom hostnames if you have no legacy domain redirects.
   - Export `TF_VAR_*` (API token, account ID, `catalogue`, Google/Entra IdP credentials) and R2 backend credentials, then run `tofu init && tofu plan && tofu apply`.
   - Copy generated outputs (`tofu output`) — tunnel tokens (`yyc-stream`, `yyc-deploy`, `yyc-ai-pigeon`, `mailmerge`, `aiwatch`) and Access OIDC / service tokens — into your Secrets and re-seal.
3. **Create Cloudflare Hyperdrive (`yyc-pg`):** Point Hyperdrive at the `yyc-stream` tunnel endpoint for Postgres role `yyc_edge` (database `app`) and update `news-stream/web-app/wrangler.toml` with the new Hyperdrive ID.

### Step 8: Deploy workloads & edge Workers

1. **Kubernetes apps:**
   ```bash
   kubectl apply -k news-stream/deploy/clusters/talos/apps
   kubectl apply -k news-stream/deploy/clusters/talos/aiwatch
   kubectl apply -k news-stream/deploy/clusters/talos/feishu-index
   ```
   (Or configure GitHub Actions environments `talos-cluster`, `talos-nodes`, `yyc-apps`, `cloudflare`, and `web-app` on your fork with `YYC_DEPLOY_ACCESS_CLIENT_ID/_SECRET` so workflows deploy automatically on push to `main`.)
2. **NewsWatch edge frontend (`yyc-web`):** Deploy `news-stream/web-app/` via Wrangler (`wrangler deploy` + secrets `VIDEO_S3_ACCESS_KEY`, `VIDEO_S3_SECRET_KEY`, `JARVIS_LIVE_SECRET`, `YYC_EDGE_SECRET`).
3. **Router Worker (`yyc-edge`):** Deploy manually from `news-stream/edge/` (`./deploy.sh` with `YYC_CF_API_TOKEN` and `YYC_EDGE_SECRET`). Update `wrangler.toml` routes and `MOVED` hostnames in `worker.js` for your domain.
4. **Optional Workers:** Deploy `labels/worker/`, `nametags/worker/`, `apps/` (Android APK Worker), and `ai-watch/edge/` via their respective Wrangler configs / workflows.
5. **Verify:** Confirm `kubectl -n yyc get pods` shows all Deployments ready, `socks.egress:1080` pods are healthy, `https://<your-newswatch-host>/` renders public streams from Hyperdrive, and `/app/monitor` + `/app/live` update cleanly.
