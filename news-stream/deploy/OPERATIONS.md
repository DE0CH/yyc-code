# YYC Cluster, NewsWatch & Supporting Apps — Operations & Pitfalls

Day-2 operational notes and hard-won pitfalls for `yyc-talos`, Postgres HA, NewsWatch (`newswatch.yyc-internal.com`), and supporting apps (`feishu-index`, `ai-watch`, `labels`, `nametags`, `yyc-health-ios`). For fresh installation on a separate cluster, see [REPRODUCE.md](REPRODUCE.md).

---

## 1. Cluster (`yyc-talos`) & Networking

- **Never use the generic Talos `installer` image on Hetzner arm64 nodes:**
  - `cax*` nodes boot a UKI that carries the kernel command line. Generic `factory.talos.dev/installer/...` omits `talos.platform=hcloud` and `net.ifnames=0`, booting the node as platform `metal` with `enp*` interfaces and clearing cached platform network config. Always use `factory.talos.dev/hcloud-installer/...` (`release.env`, enforced by `node-work.sh`).
  - **Recovery if broken:** Hetzner console → Reset → press Space for boot menu → pick the previous `Talos (vX)` entry (never "Reset to maintenance mode") → if `talosctl get platformmetadata` still reports `metal`, apply `patches/eth0-dhcp.yaml` with `--mode=no-reboot` → run `talosctl upgrade --image <hcloud-installer>:<version>`. Always verify every node's stored machine config (`talosctl -n <ip> get machineconfig -o jsonpath='{.spec}' | grep factory`), not only newly upgraded nodes.
- **NAT & WARP egress (`yyc-nat2`):**
  - Workers have no public IPs; private-network `0.0.0.0/0` routes through `yyc-nat2` (`10.0.0.29`, jump alias `10.0.0.30`).
  - Cloudflare tunnel edge traffic (`nftables` set `direct`) exits via `yyc-nat2`'s own public IPv4 so sites stay reachable when WARP drops; all other IPv4 exits through `warp0`, because dozens of news sites refuse Hetzner datacenter IPv4 ranges while accepting WARP.
  - **WARP watchdog rule:** `yyc-warp-check.timer` probes an external endpoint over `warp0` every minute (3 s timeout) and restarts `wg-quick@warp0` on **every** failure (~3 s pause). Never add a multi-minute cooldown after a failed restart (a 10-minute cooldown previously extended every failed recovery into a 10-minute outage).
  - **Replacing the NAT/jump box:** Never put the alias IP (`10.0.0.30`) on a new server before Hetzner assigns it (otherwise the new box answers the old box's IP locally). Preserve `/etc/ssh/ssh_host_*` keys from the replaced jump host so CI/operator `known_hosts` stay valid. Moving the NAT route drops active connections once; `cloudflared` replicas recover within seconds to a few minutes.
  - **WARP colo matters for scraping:** WARP exits from the nearest Cloudflare colo (anycast). Some colos (e.g. `HEL`) are refused by many HK news sites that accept `PRG`/`FRA`. Test sample sources from a pod pinned to a new location before moving scraping workloads there.
- **Pod DNS must not traverse WARP:** Configure cluster nodes to resolve DNS over IPv6 (or via `yyc-nat2`'s `dnsmasq`) rather than routing UDP/53 through WARP, which can stall silently for minutes to hours on a single node.
- **News pool poller handover (`pool=news`):**
  - `poller` requests `2 Gi` memory with `maxUnavailable: 0` (hands over via advisory lock), requiring **two poller pods simultaneously** during a rollout. If `yyc-apps` times out with a `Pending` poller pod, find the emptiest news node (`kubectl describe node`), cordon it, evict one replica of a 2-replica Deployment (`flagd`, `mailmerge`), and uncordon; the poller schedules immediately.
- **Hetzner account-wide limits:** Shared vCPU and primary IP limits (including IPv6 primary IPs and private LoadBalancers) apply across **all projects** on the Hetzner account. Resizing a server in place (`change-type`) can fail with `resource_limit_exceeded` *after* powering the server off — check total account vCPUs first.
- **Never exec heavy commands inside serving pods:** Ad-hoc scripts share the pod's cgroup memory limit and can OOM-kill `poller` or `monitor`. Run one-off tasks in a separate Job pod (`cluster/run.sh` or `kubectl create job`).

---

## 2. PostgreSQL HA (`pg` & `magpie-pg`)

- **Three-copy synchronous HA:** Both `pg` (`db1..3`, `cpx42` 16 GB) and `magpie-pg` (`w1..3`) run 3 CloudNativePG instances (`any 1`, `dataDurability: required`, `failoverQuorum`, `primaryUpdateStrategy: supervised`).
- **Stalled-storage failover (~30 s unplanned failover):**
  - A primary whose network-attached volume stalls can continue answering reads (so CNPG readiness passes) while every commit hangs indefinitely and CNPG's pre-shutdown `CHECKPOINT` blocks up to the default 1800 s `stopDelay`.
  - Mitigations enforced by `pg-heartbeat/tests/clusters.rs`: `stopDelay: 15`, `switchoverDelay: 15`, `smartShutdownTimeout: 5`, `tcp_user_timeout: 10000`, `checkpoint_timeout: 5min`, plus Deployment `db/pg-heartbeat` (`pg-heartbeat/`), which writes a heartbeat row every 2 s, deletes a primary pod whose writes stall for 10 s (when a standby is ready and no planned switchover is active), and resets its Hetzner node if termination stalls 20 s later.
- **Planned switchover (`db/switchover.py CLUSTER TARGET`):** Always use `switchover.py` for planned primary moves (node upgrades/resizes). It runs a `CHECKPOINT` on the target standby first (avoiding an ~80 s post-promotion flush stall), fences writes briefly (~7–10 s), and switches over cleanly with application retry handling.
- **Slow `data_posts_search` / TOASTed tsvector planner flip:**
  - Postgres defaults `ts_match_vq(tsvector, tsquery)` to `COST 1` and ignores TOAST detoasting cost, which can cause recent-day searches to scan every post in the date range instead of BitmapAnding `posts_words` (GIN) and `posts_day`, exceeding `yyc_readonly`'s 30 s `statement_timeout`.
  - Keep `ALTER FUNCTION ts_match_vq(tsvector, tsquery) COST 100` in database `app` and `autovacuum_analyze_scale_factor = 0.005` on `posts`. Always test query plans on a cold date range on a standby (`pg_is_in_recovery()`), not the primary.
- **Ghost advisory locks (`corpus.lock_connect`):** Lock connections set `idle_session_timeout` (90 s) and `tcp_user_timeout` (30 s) with a 15 s holder heartbeat. If a network drop ever leaves a stale lock holder, terminate idle `app`-role sessions via `pg_terminate_backend` (do not terminate `yyc-live`).
- **Backups & restore verification:** Continuous WAL + base backups go to `yyc-pg-pitr`; daily locked `pg_dump`s go to `yyc-pg-backups` (Object Lock 30 days); hourly off-site mirror goes to Cloudflare R2 `yyc-pg-offsite` (14-day bucket lock). Weekly `db/restore-test.yaml` restores a throwaway cluster from Hetzner (odd ISO weeks) or R2 (even weeks), checks `ops.heartbeat` and `pg_amcheck`, and records results in `ConfigMap db/restore-test-<cluster>`. Remember to re-run `GRANT CONNECT ON DATABASE app TO cnpg_metrics_exporter` after any `pg_dump` restore.
- **Monitor OOM pitfall:** Any month-to-date query over `provider_snapshots` (e.g. `infra/cost-profile.py` `snaps()`) must project only needed JSONB keys in SQL rather than loading whole snapshot rows into Python, or memory grows across the month until `monitor` OOM-kills. When a Deployment sits at `0/1`, inspect `lastState.terminated.reason` and restart count before blaming readiness probes.

---

## 3. NewsWatch Pipeline, Scraping & Edge App

- **Scoring pipeline & cost traps:**
  - Two-stage scoring: stage 1 screens every post; posts scoring ≥ `streams.SCREEN` (20) go to stage 2 (`streams.CONFIRM_MODEL`, batched 10 posts/call) which writes final scores, sentiment, labels, category, reason, and AI title.
  - Keep `briefs/<id>.md` backgrounds short (~4k characters each; long research originals stay in `briefs/sources/`, unread). Every scoring call carries all stream backgrounds — overly long backgrounds push calls past OpenRouter's 100k-token price tier.
  - Backlogs: no stage processes a backlog automatically after an outage; use `news-stream/infra/backlog.py` when an intentional backfill is wanted.
- **Text-only & TikTok media:**
  - `nomedia.py` blocks images, video, audio, and fonts on every browser context (`tests/test_nomedia.py` enforces `nomedia.block(ctx)`), and HTTP fetchers reject media bodies (`HTTP 415`).
  - The sole exception is `tiktok_video.py` (Deployment `tiktok-videos`), which downloads stage-1-passing TikTok videos **only from the cluster's direct/WARP IP** (never residential or ISP proxy) to `yyc-tiktok-videos`; `yyc-web` issues 1-hour presigned URLs for approved accounts.
- **Proxy discipline & anti-bot pitfalls:**
  - **One shared residential sub-user (`RESI_PROXY`):** All residential traffic shares one sub-user (`resi.py` appends exit country & sticky session and tracks per-site/per-job bytes in `kv`). Never route YouTube audio through the residential proxy.
  - **ISP proxy concurrency lock (`ISP_PROXY`):** The dedicated ISP proxy accepts one client at a time (a second concurrent connection gets `403 Tunnel connection failed`). All jobs and manual probes must acquire the Postgres advisory lock (`sites_fetch.isp_lock()` / `media.youtube_lock`).
  - **Do not override `User-Agent` with `curl_cffi`:** Sending a custom `User-Agent` over `curl_cffi` `impersonate="chrome"` creates a UA/TLS mismatch that triggers reCAPTCHA/Cloudflare walls across every IP. Omit custom `User-Agent` headers when impersonating (use `impersonate="safari_ios"` for mobile pages), and always A/B test headers on the same IP before escalating to residential proxies or captcha solvers.
  - **Paywalls & browsers (`paywall.py`, `browser_fetch.py`):** Reuters content API + sitemaps use CapSolver `DatadomeSliderTask` over a sticky GB residential session; Bloomberg reads `__NEXT_DATA__` `story.body` (residential fallback on PerimeterX 403); paywalled outlets (FT, Nikkei, Mingtiandi, HKEJ/HKET paid) store public excerpts then fetch `archive.today` snapshots via the ISP IP + 2Captcha reCAPTCHA. Every `xvfb-run` CronJob must be invoked via `sh -c 'xvfb-run ...; exit $?'` so `xvfb-run` is not container PID 1 (as PID 1 it misses Xvfb's readiness signal and hangs).
  - **WiseSearch relay (`wisers`):** Holds a single long-lived WisersOne session (state in Postgres `wisers/store.py`, leader lock hands over on rollouts without re-login). Health checks run every 5 min (`getUserCustomConfig`, alerting after 2 consecutive failures). Manual recovery: `kubectl -n yyc exec deploy/wisers -- python3 /app/wisers/login.py /var/lib/wisers/login`.
- **Edge app (`web-app/`), gated preload & dashboards:**
  - Public reading is open; Cloudflare Access protects `/app/*`. On public pages, `web-app/src/server/reader.ts` forwards the host-scoped `CF_Authorization` cookie to `/app/me` (keep the Access app's cookie path attribute off) so Access validates it — never validate/trust cookies directly in the Worker, and keep gated reads inside `createIsomorphicFn` rather than public server functions.
  - `/app/live` (desktop wall) and `/app/health` (mobile system health) are strictly view-only (zero clickable links, buttons, or inputs — enforced by tests). All status colors are mapped centrally in `web-app/src/lib/healthStates.ts` (dark-cockpit rule: normal items carry no status badge).
  - **Testing (`news-stream-tests.yml`):** Full suite runs in 16 sharded CI jobs against fresh Postgres databases. Run individual files locally with `tests/run_shard.py --files tests/test_x.py` against local Postgres 16 (`claude`/`dev`). For TanStack Start page tests against a dev DB copy, publish the search dictionary first (`DATABASE_URL=... python3 -c 'import searchtext; searchtext.publish_edge()'`) or search/analytics endpoints return server errors.
- **Prepaid provider monitoring ("runway"):**
  - Check remaining days (`balance / 7-day average daily spend`) via:
    - OpenRouter: `GET /api/v1/credits` + `GET /api/v1/activity` (with `OPENROUTER_MANAGEMENT_KEY`, `User-Agent: curl/8` — Python `urllib`'s default UA is blocked).
    - IPRoyal: `GET resi-api.iproyal.com/v1/residential-subusers/<hash>` + `data-usage-report`.
    - TikHub: `GET api.tikhub.io/api/v1/tikhub/user/get_user_info`.
    - AnyAPI: `GET api.getanyapi.com/v1/balance`.
    - 2Captcha / CapSolver: `POST /getBalance`.
  - Exclude zero-balance outage days when averaging daily burn rate.

---

## 4. Supporting Apps

- **`feishu-index` (`feishu-index/`):**
  - Feishu China (`open.feishu.cn`) and Lark International (`open.larksuite.com`) are separate platforms; apps are not interchangeable.
  - A custom app with Bot capability counts as "anyone in the organization" for link-sharing (`tenant_readable`/`tenant_editable`): `feishu-index` indexes and searches only the configured shared folder (`FEISHU_FOLDER_TOKEN`), while the `/v1/feishu/open-apis/...` passthrough reaches any file/doc token accessible to the app (blocking sharing/member/ownership/subscription endpoints with `403`).
  - Tenant scopes: `drive:drive`, `drive:file`, and `docs:doc` require Feishu tenant admin approval; `docx:document`, `sheets:spreadsheet`, `bitable:app`, `board:whiteboard:node:*`, and `wiki:*` auto-approve.
  - API quirks: `docx/v1/documents/blocks/convert` requires `docx:document.block:convert`; strip `table.property.merge_info` before inserting converted blocks via `POST .../descendant` (otherwise `1770001 invalid param`). Files > 20 MB stream in 4 MB chunks via `upload_prepare`/`upload_part`/`upload_finish`.
  - Embeddings use OpenRouter `qwen/qwen3-embedding-8b` at 3072 dims (`halfvec` in pgvector).
- **`ai-watch` (`ai-watch/`):**
  - Workers share a merged browser cookie state stored in Postgres table `browser_state`. Renew expired logins (`login_needed`) using two CDP browsers over the HK residential proxy: Patchright Chrome (`--disable-features=FedCm`) for Google + Dola, and pinned **Chrome for Testing 151** for Perplexity (Cloudflare Turnstile rejects 2Captcha tokens in newer Google Chrome builds; the render hook polls every 1 ms with `isolated_context=False`), then merge with `python -m aiwatch.login --merge ... --save` (dropping Google's own cookies).
  - Google drops `site:` filters without a time filter (`tbs`), so "Any time" uses an explicit `2005`–today date range and one query per site (avoiding `site:a OR site:b`).
- **`labels` (`labels/`):**
  - v2 contract (`/api/v2`; `/api/v1/*` returns `410`): callers send finished 1-bit printer bitmaps (`848 × 590`, 106 bytes/row MSB-first, 62,540 bytes per label). Templates (`design.json`, `design.md`, 4 examples, `files/`) use per-person edit locks with explicit override (`lock/override`).
  - Pitfalls: Cloudflare Durable Object calls cap at 32 MiB (batch large print requests in groups of 100); font assets are stored brotli-compressed (`curl --compressed`).
- **`nametags` (`nametags/`):**
  - Worker `yyc-nametags` (SQLite Durable Object) serves staff review at `tags.yyc-internal.com` (Access) and public registration at `register.yyc-internal.com/e/<event>` (Cloudflare Turnstile). After a Worker deploy, the Durable Object can serve old code for ~4 minutes (`The RPC receiver does not implement the method`); wait before treating a deploy as broken.
- **`yyc-health-ios` (`DE0CH/yyc-health-ios`):**
  - Single-WKWebView UIKit app rendering `/app/health` (`Fusion Pixel 10` at 10 px, whole-pixel layout; exclude `.hp` from `:lang(en)` font rules in `house.css`). Signs in via `ASWebAuthenticationSession` to `/app/health/app-signin`.
