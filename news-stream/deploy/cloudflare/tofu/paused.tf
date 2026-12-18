# Extra pause routes for tunnel-only user-facing YYC hostnames when `local.paused = true` (main.tf).
# Operational hostnames (`k8s-deploy`, `jump`, `db`) stay untouched for draining, backups, and teardown.
locals {
  paused_extra_routes = local.paused ? toset([
    "ai.${local.domain}/*",
    "mailmerge.${local.domain}/*",
    "mailmerge.deyaochen.com/*",
    "mcp.${local.domain}/*",
  ]) : toset([])
}

resource "cloudflare_workers_route" "paused_extra" {
  for_each = local.paused_extra_routes
  zone_id  = local.zone
  pattern  = each.value
  script   = "yyc-paused"
}
