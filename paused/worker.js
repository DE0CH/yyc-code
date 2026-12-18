// Bilingual shutdown Worker (`yyc-paused`) for all paused YYC tools & platforms.
// Serves a clean EN/zh-Hant notice to browsers and HTTP 503 JSON to all API / WebSocket / DAV / MCP callers.

const SERVICE_NAMES = {
  "ai.yyc-internal.com": { en: "YYC AI", zh: "YYC AI" },
  "ai.yyc.deyaochen.com": { en: "YYC AI", zh: "YYC AI" },
  "drive.yyc-internal.com": { en: "YYC Drive", zh: "YYC 雲端硬碟 (Drive)" },
  "newswatch.yyc-internal.com": { en: "NewsWatch", zh: "新聞監察 (NewsWatch)" },
  "yyc.deyaochen.com": { en: "NewsWatch", zh: "新聞監察 (NewsWatch)" },
  "yyc-beta.deyaochen.com": { en: "NewsWatch", zh: "新聞監察 (NewsWatch)" },
  "mailmerge.yyc-internal.com": { en: "MailMerge", zh: "郵件合併 (MailMerge)" },
  "mailmerge.deyaochen.com": { en: "MailMerge", zh: "郵件合併 (MailMerge)" },
  "aiwatch.yyc-internal.com": { en: "AI Watch", zh: "AI 觀察 (AI Watch)" },
  "labels.yyc-internal.com": { en: "YYC Labels", zh: "YYC 標籤 (Labels)" },
  "tags.yyc-internal.com": { en: "YYC Name Tags", zh: "YYC 名牌 (Name Tags)" },
  "register.yyc-internal.com": { en: "YYC Event Registration", zh: "YYC 活動報名" },
  "mcp.yyc-internal.com": { en: "YYC MCP", zh: "YYC MCP" },
};

const API_PREFIXES = ["/api/", "/v1/", "/v2/", "/dav/", "/data/", "/paseo-ws", "/mcp", "/ops/"];

function isApiRequest(request, url) {
  if (request.headers.get("upgrade")?.toLowerCase() === "websocket") return true;
  if (request.method !== "GET" && request.method !== "HEAD") return true;
  if (API_PREFIXES.some((p) => url.pathname === p.replace(/\/$/, "") || url.pathname.startsWith(p))) return true;
  const accept = request.headers.get("accept") || "";
  if (accept && !accept.includes("text/html") && !accept.includes("*/*")) return true;
  return false;
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function htmlPage(svc) {
  const en = escapeHtml(svc.en);
  const zh = escapeHtml(svc.zh);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${en} — No Longer Available / 已停止服務</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      margin: 0; min-height: 100vh; display: grid; place-items: center;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang HK", "Noto Sans TC", sans-serif;
      background: #111315; color: #f1f3f5; padding: 24px;
    }
    main {
      max-width: 560px; width: 100%; border: 1px solid #2c3036; border-radius: 14px;
      padding: 32px 28px; background: #181b1f; box-shadow: 0 12px 32px rgba(0,0,0,.35);
    }
    .badge {
      display: inline-block; font-size: 12px; font-weight: 600; letter-spacing: .06em;
      text-transform: uppercase; padding: 4px 10px; border-radius: 999px;
      background: rgba(245, 158, 11, .16); color: #fbbf24; margin-bottom: 16px;
    }
    h1 { margin: 0 0 8px; font-size: 24px; line-height: 1.3; }
    h2 { margin: 0 0 16px; font-size: 20px; line-height: 1.4; font-weight: 500; color: #cbd5e1; }
    p { margin: 0 0 10px; font-size: 15px; line-height: 1.6; color: #94a3b8; }
    hr { border: 0; border-top: 1px solid #2c3036; margin: 20px 0; }
  </style>
</head>
<body>
  <main>
    <span class="badge">Service Notice · 服務通知</span>
    <h1>${en} is no longer available.</h1>
    <h2>${zh} 已停止服務。</h2>
    <hr>
    <p>YYC AI, NewsWatch, Drive, MailMerge, AI Watch, Labels, and Name Tags have been paused. All API endpoints are disabled.</p>
    <p>YYC AI、新聞監察 (NewsWatch)、雲端硬碟 (Drive)、郵件合併 (MailMerge)、AI 觀察、標籤及名牌服務已暫停運作，所有 API 接口均已停用。</p>
  </main>
</body>
</html>`;
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const host = url.hostname.toLowerCase();
    const svc = SERVICE_NAMES[host] || { en: "This YYC service", zh: "此 YYC 服務" };

    if (isApiRequest(request, url)) {
      return new Response(
        JSON.stringify({
          error: "service_unavailable",
          service: svc.en,
          message: `${svc.en} is no longer available. / ${svc.zh} 已停止服務。`,
        }),
        {
          status: 503,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "retry-after": "86400",
          },
        },
      );
    }

    return new Response(htmlPage(svc), {
      status: 503,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "retry-after": "86400",
      },
    });
  },
};
