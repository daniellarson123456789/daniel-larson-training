// AI crawler visit recorder. Adds nothing to, and changes nothing in, any response.
// Only requests whose User-Agent names a known crawler are recorded; people are not logged.
// Recording happens after the response continues (waitUntil) and any failure is swallowed.

const BOTS = [
  ["GPTBot", /GPTBot/i],
  ["OAI-SearchBot", /OAI-SearchBot/i],
  ["ChatGPT-User", /ChatGPT-User/i],
  ["Claude-SearchBot", /Claude-SearchBot/i],
  ["Claude-User", /Claude-User/i],
  ["ClaudeBot", /ClaudeBot|Claude-Web|anthropic-ai/i],
  ["Perplexity-User", /Perplexity-User/i],
  ["PerplexityBot", /PerplexityBot/i],
  ["Applebot-Extended", /Applebot-Extended/i],
  ["Applebot", /Applebot/i],
  ["Bingbot", /bingbot|BingPreview|adidxbot/i],
  ["Googlebot", /Googlebot|Google-InspectionTool|GoogleOther|Storebot-Google|Google-Extended/i],
  ["DuckAssistBot", /DuckAssistBot/i],
  ["Meta-ExternalAgent", /meta-externalagent|meta-externalfetcher|FacebookBot/i],
  ["Bytespider", /Bytespider/i],
  ["CCBot", /CCBot/i],
  ["Amazonbot", /Amazonbot/i],
  ["DuckDuckBot", /DuckDuckBot/i],
  ["MistralAI-User", /MistralAI-User/i],
  ["YouBot", /YouBot/i],
  ["cohere-ai", /cohere-ai/i],
  ["Diffbot", /Diffbot/i],
  ["ImagesiftBot", /ImagesiftBot/i],
  ["Timpibot", /Timpibot/i],
  ["PetalBot", /PetalBot/i],
  ["YandexBot", /YandexBot/i],
];

const SKIP_EXT = /\.(?:css|js|mjs|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|mp4|webm|mp3|pdf|zip)$/i;

function botName(ua) {
  for (const [name, re] of BOTS) if (re.test(ua)) return name;
  return null;
}

function etDate(d) {
  // YYYY-MM-DD in America/New_York
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  return p;
}

async function record(ev) {
  const token = (typeof process !== "undefined" && process.env && process.env.BLOB_READ_WRITE_TOKEN) || "";
  if (!token) return;
  const storeId = (token.split("_")[3] || "").toLowerCase();
  const id = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  const pathname = "hits/" + ev.site + "/" + ev.date + "/" + id + ".json";
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 4000);
  try {
    await fetch("https://vercel.com/api/blob/?" + new URLSearchParams({ pathname }).toString(), {
      method: "PUT",
      headers: {
        authorization: "Bearer " + token,
        "x-api-version": "13",
        "x-vercel-blob-store-id": storeId,
        "x-vercel-blob-access": "private",
        "x-add-random-suffix": "0",
        "x-content-type": "application/json",
      },
      body: JSON.stringify(ev),
      signal: ctl.signal,
    });
  } catch (e) {
    // never affect the visitor
  } finally {
    clearTimeout(t);
  }
}

export default function middleware(request, context) {
  try {
    const ua = request.headers.get("user-agent") || "";
    const bot = botName(ua);
    if (!bot) return;
    if (request.method !== "GET" && request.method !== "HEAD") return;
    const url = new URL(request.url);
    const host = (request.headers.get("host") || url.hostname).toLowerCase();
    let path = url.pathname;
    // The deals domain is forwarded to the site project under /__apex/ (proxy project only).
    if (path === "/__apex" || path.startsWith("/__apex/")) path = path.slice("/__apex".length) || "/";
    if (path.startsWith("/_astro/") || SKIP_EXT.test(path)) return;
    let site = null;
    if (host === "realestatefastpass.com" || host === "www.realestatefastpass.com") site = "realestatefastpass.com";
    else if (host === "cheapestfloridarealestatecourse.com" || host === "www.cheapestfloridarealestatecourse.com") site = "cheapestfloridarealestatecourse.com";
    if (!site) return; // preview / *.vercel.app hosts are not counted
    const now = new Date();
    const ev = {
      ts: now.toISOString(),
      date: etDate(now),
      site,
      bot,
      path,
      method: request.method,
      ua: ua.slice(0, 300),
      country: request.headers.get("x-vercel-ip-country") || null,
    };
    const p = record(ev);
    if (context && typeof context.waitUntil === "function") context.waitUntil(p);
  } catch (e) {
    // never affect the visitor
  }
  return; // continue to the normal response unchanged
}
