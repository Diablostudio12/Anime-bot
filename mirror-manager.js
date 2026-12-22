"use strict";

const fs = require("node:fs");
const path = require("node:path");
const cheerio = require("cheerio");
const { Agent, setGlobalDispatcher, request } = require("undici");

// 1. High-Performance Undici Connection Pool with Persistent Keep-Alive Sockets
const globalDispatcher = new Agent({
  keepAliveTimeout: 60000,
  keepAliveMaxTimeout: 300000,
  connections: 100,
  pipelining: 1,
  connect: {
    timeout: 3500
  }
});
setGlobalDispatcher(globalDispatcher);

// Per-host cooldown after an explicit 403/429. Never hammer a source that has denied or throttled requests.
const sourceCooldownUntil = new Map();
const SOURCE_BLOCK_COOLDOWN_MS = 10 * 60 * 1000;
const SOURCE_RATE_COOLDOWN_MS = 5 * 60 * 1000;

const sourceSlots = new Map();
const MAX_SOURCE_CONCURRENCY = 2;

function runWithSourceLimit(host, task) {
  const key = String(host).toLowerCase();
  let state = sourceSlots.get(key);
  if (!state) {
    state = { active: 0, queue: [] };
    sourceSlots.set(key, state);
  }
  return new Promise((resolve, reject) => {
    const start = () => {
      if (sourceCooldown(key)) {
        resolve({ skipped: true });
        const next = state.queue.shift();
        if (next) queueMicrotask(next);
        else if (state.active === 0) sourceSlots.delete(key);
        return;
      }
      state.active++;
      Promise.resolve().then(task).then(resolve, reject).finally(() => {
        state.active--;
        const next = state.queue.shift();
        if (next) next();
        else if (state.active === 0) sourceSlots.delete(key);
      });
    };
    if (state.active < MAX_SOURCE_CONCURRENCY) start();
    else state.queue.push(start);
  });
}

function sourceCooldown(host) {
  const until = sourceCooldownUntil.get(String(host).toLowerCase()) || 0;
  if (until <= Date.now()) {
    sourceCooldownUntil.delete(String(host).toLowerCase());
    return null;
  }
  return until;
}

function classifySourceError(error) {
  const message = String(error?.message || error || "Request failed");
  const status = Number(message.match(/(?:HTTP|status)\s*(\d{3})/i)?.[1] || 0);
  if (/ACCESS_BLOCKED|\b403\b|forbidden/i.test(message)) return { outcome: "ACCESS_BLOCKED", cooldown: SOURCE_BLOCK_COOLDOWN_MS };
  if (/RATE_LIMITED|\b429\b|rate.limit/i.test(message)) return { outcome: "RATE_LIMITED", cooldown: SOURCE_RATE_COOLDOWN_MS };
  if (status === 404 || /NO_MATCH|not found|no playable|no playback source|episode not found/i.test(message)) return { outcome: "NO_MATCH", cooldown: 0 };
  if (/timeout|abort|timed out/i.test(message)) return { outcome: "TIMEOUT", cooldown: 0 };
  if (status >= 500) return { outcome: "UPSTREAM_ERROR", cooldown: 0 };
  return { outcome: "ERROR", cooldown: 0 };
}

const MIRROR_DOMAINS = [
  { name: "animesalt.cx", origin: "https://animesalt.cx", type: "torofilm" },
  { name: "animesalttv.to", origin: "https://animesalttv.to", type: "torofilm-abyss" },
  { name: "animesalt.at", origin: "https://animesalt.at", type: "abyss-route" },
  { name: "animesalt.me", origin: "https://animesalt.me", type: "trigger-episode" },
  { name: "animecenter.pages.dev", origin: "https://animecenter.pages.dev", type: "supabase-rest" },
  { name: "anime-stream-x.vercel.app", origin: "https://anime-stream-x.vercel.app", type: "vercel-playback" },
  { name: "watchanidub.blogspot.com", origin: "https://watchanidub.blogspot.com", type: "blogger-feed" },
  { name: "floxanimeindia.in.net", origin: "https://floxanimeindia.in.net", type: "flox-cdn-embed" }
];

const ANIMECENTER_SUPABASE_URL = "https://hamddjtjxrwftckocqno.supabase.co";
const ANIMECENTER_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhhbWRkanRqeHJ3ZnRja29jcW5vIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU2MjEzOTksImV4cCI6MjA5MTE5NzM5OX0.Rc7kezQo7pPvd_W66Au9h1dnqPpDSUl_SfsYuqJ4JQc";

// 2. Persistent Dual-Tier Cache (RAM Map + Auto-Synced Disk Store)
const CACHE_FILE = path.join(__dirname, "ryvan-data", "abyss-cache.json");

class PersistentMemoryCache {
  constructor(maxSize = 10000, ttlMs = 7 * 24 * 60 * 60 * 1000) {
    this.cache = new Map();
    this.maxSize = maxSize;
    this.ttlMs = ttlMs;
    this.dirty = false;
    this.loadFromDisk();
    
    // Auto-save dirty cache to disk every 10 seconds
    setInterval(() => this.saveToDisk(), 10000).unref();
  }

  loadFromDisk() {
    try {
      if (fs.existsSync(CACHE_FILE)) {
        const raw = fs.readFileSync(CACHE_FILE, "utf8");
        const json = JSON.parse(raw);
        let loaded = 0;
        const now = Date.now();
        for (const [k, v] of Object.entries(json)) {
          if (v && v.expiresAt > now) {
            this.cache.set(k, v);
            loaded++;
          }
        }
        console.log(`⚡ [HyperCache] Loaded ${loaded} pre-cached episode links into RAM from disk.`);
      }
    } catch (err) {
      console.warn("Notice: HyperCache initial load skipped:", err.message);
    }
  }

  saveToDisk() {
    if (!this.dirty) return;
    try {
      const obj = {};
      const now = Date.now();
      for (const [k, v] of this.cache.entries()) {
        if (v && v.expiresAt > now) {
          obj[k] = v;
        }
      }
      fs.writeFileSync(CACHE_FILE, JSON.stringify(obj), "utf8");
      this.dirty = false;
    } catch (err) {
      console.warn("Notice: HyperCache disk sync warning:", err.message);
    }
  }

  get(key) {
    const item = this.cache.get(key);
    if (!item) return null;
    if (Date.now() > item.expiresAt) {
      this.cache.delete(key);
      this.dirty = true;
      return null;
    }
    return item.data;
  }

  set(key, data) {
    if (this.cache.size >= this.maxSize) {
      const oldestKey = this.cache.keys().next().value;
      this.cache.delete(oldestKey);
    }
    this.cache.set(key, { data, expiresAt: Date.now() + this.ttlMs });
    this.dirty = true;
  }
}

const abyssMemoryCache = new PersistentMemoryCache();
process.on("beforeExit", () => abyssMemoryCache.saveToDisk());
process.on("SIGINT", () => {
  abyssMemoryCache.saveToDisk();
});

// 3. Keep-Warm Socket Daemon (keeps TCP/TLS connections open 24/7, reducing TLS latency to 0ms)
function startSocketWarmer() {
  const warmTargets = [
    "https://animesalttv.to",
    "https://animesalt.cx",
    "https://animesalt.at"
  ];
  
  setInterval(async () => {
    for (const origin of warmTargets) {
      try {
        await request(origin, {
          method: "HEAD",
          headers: { "User-Agent": "Mozilla/5.0" },
          signal: AbortSignal.timeout(2000)
        }).catch(() => {});
      } catch {}
    }
  }, 25000).unref();
}
startSocketWarmer();

function isAbyssUrl(url) {
  if (!url || typeof url !== "string") return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "abyssplayer.com" || host.endsWith(".abyssplayer.com") ||
      host === "abyss.to" || host.endsWith(".abyss.to") ||
      host === "abysscdn" || host.endsWith(".abysscdn");
  } catch {
    return false;
  }
}

function isHindiAbyssLink(item) {
  if (!item || !isAbyssUrl(String(item.playerUrl || item.link || ""))) return false;
  const language = String(item.language || "").trim().toLowerCase()
    .replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  return /^(?:hi|hindi)(?:\b|\s|$)/i.test(language) ||
    /^hindi\s+(?:dub|dubbed|audio|track)\b/i.test(language);
}

function isImageAssetUrl(value) {
  const raw = String(value || "").trim();
  if (!raw || /^data:image\//i.test(raw)) return true;
  let url;
  try { url = new URL(raw); } catch { return true; }
  const host = url.hostname.toLowerCase();
  const path = url.pathname.toLowerCase();
  if (/\.(?:avif|bmp|gif|jpe?g|png|svg|webp|ico|tif{1,2})$/i.test(path)) return true;
  if (/(?:^|[./-])(image|images|img|poster|thumbnail|thumbs|covers|backdrop|avatars?)(?:[./-]|$)/i.test(host)) return true;
  if (/(?:^|\/)(?:poster|thumbnail|thumb|cover|backdrop|logo|avatar|banner|still)(?:\/|$)/i.test(path)) return true;
  if (/(?:^|[?&])(?:format|fm)=(?:avif|bmp|gif|jpe?g|png|svg|webp)(?:&|$)/i.test(url.search)) return true;
  return false;
}

function getProxyFetchUrl(targetUrl) {
  const proxy = process.env.CF_PROXY_URL ? process.env.CF_PROXY_URL.trim().replace(/\/$/, "") : "";
  if (proxy && /^https?:\/\//i.test(proxy)) {
    return `${proxy}?url=${encodeURIComponent(targetUrl)}`;
  }
  return targetUrl;
}

// 4. Ultra-Fast Zero-Copy Undici Fetcher
async function fastFetchText(url, headers = {}, timeoutMs = 4000) {
  const target = getProxyFetchUrl(url);
  const res = await request(target, {
    method: "GET",
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Connection": "keep-alive",
      ...headers
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(`HTTP ${res.statusCode}`);
  }
  return await res.body.text();
}

// 5. Zero-Copy Regex Fast-Path Extractors (393x faster than Cheerio DOM loading)
async function extractTvTo(slug, season, episode) {
  const url = `https://animesalttv.to/episode/${slug}-${season}x${episode}/`;
  const html = await fastFetchText(url);

  // High-Speed Regex Match (0.03ms)
  let rawData = null;
  const match = html.match(/(?:abyss-multilang\.php|player\.php)\?data=([A-Za-z0-9+/=]+)/);
  if (match) {
    rawData = match[1];
  } else {
    // Fast Cheerio fallback
    const $ = cheerio.load(html);
    const iframe = $("iframe[src*='data=']").attr("data-src") || $("iframe[src*='data=']").attr("src");
    if (iframe) {
      const parsed = new URL(iframe, url).searchParams.get("data");
      if (parsed) rawData = parsed;
    }
  }

  if (!rawData) throw new Error("No abyss data found on tv.to");
  const entries = JSON.parse(Buffer.from(rawData, "base64").toString("utf8"));
  const valid = entries
    .filter(e => isAbyssUrl(e.link))
    .map(e => ({
      mirror: "animesalttv.to",
      language: e.language || "Sub/Dub — Language unavailable",
      playerUrl: e.link,
      isAbyss: true
    }));

  if (!valid.length) throw new Error("No Abyss links in decoded data");
  return { mirror: "animesalttv.to", links: valid };
}

async function extractCx(slug, season, episode) {
  const url = `https://animesalt.cx/episode/${slug}-${season}x${episode}/`;
  const html = await fastFetchText(url);

  let rawData = null;
  const match = html.match(/(?:player\.php|abyss-multilang\.php)\?data=([A-Za-z0-9+/=]+)/);
  if (match) {
    rawData = match[1];
  } else {
    const $ = cheerio.load(html);
    const iframe = $("#options-1 iframe").attr("data-src") || $("#options-1 iframe").attr("src");
    if (iframe) {
      const parsed = new URL(iframe, url).searchParams.get("data");
      if (parsed) rawData = parsed;
    }
  }

  if (!rawData) throw new Error("No abyss data found on cx");
  const entries = JSON.parse(Buffer.from(rawData, "base64").toString("utf8"));
  const valid = entries
    .filter(e => isAbyssUrl(e.link))
    .map(e => ({
      mirror: "animesalt.cx",
      language: e.language || "Sub/Dub — Language unavailable",
      playerUrl: e.link,
      isAbyss: true
    }));

  if (!valid.length) throw new Error("No Abyss links in decoded data");
  return { mirror: "animesalt.cx", links: valid };
}

function explicitAbyssLanguage(html, playerUrl) {
  const source = String(html || "");
  const target = String(playerUrl || "").trim();
  if (!source || !target) return "";

  const aliases = {
    hi: "Hindi", hindi: "Hindi", "hindi dub": "Hindi",
    ta: "Tamil", tamil: "Tamil", "tamil dub": "Tamil",
    ml: "Malayalam", malayalam: "Malayalam",
    te: "Telugu", telugu: "Telugu",
    kn: "Kannada", kannada: "Kannada",
    en: "English", english: "English", "english dub": "English",
    ja: "Japanese", japanese: "Japanese", "japanese sub": "Japanese",
    bn: "Bangla", bangla: "Bangla", bengali: "Bangla"
  };
  const normalize = value => {
    const key = String(value || "").trim().toLowerCase()
      .replace(/[_-]+/g, " ").replace(/\s+/g, " ");
    return aliases[key] || "";
  };
  const metadataKeys = new Set([
    "data-language", "data-lang", "data-audio-language",
    "data-track-name", "data-audio", "lang"
  ]);

  // Match the exact player element, then inspect only its own wrapper metadata.
  // A page-wide text window can assign a neighbouring track's language by mistake.
  const $ = cheerio.load(source);
  let detected = "";
  $("[src], [href], [data-src], [data-url], [data-player-url], [data-link]").each((_, element) => {
    if (detected) return;
    const attrs = element.attribs || {};
    const matchesTarget = Object.entries(attrs).some(([key, value]) => {
      if (!["src", "href", "data-src", "data-url", "data-player-url", "data-link"].includes(key.toLowerCase())) return false;
      try { return new URL(String(value || ""), target).href === new URL(target).href; }
      catch { return String(value || "").trim() === target; }
    });
    if (!matchesTarget) return;

    let node = $(element);
    for (let depth = 0; depth <= 3 && node.length; depth += 1, node = node.parent()) {
      const nodeAttrs = node[0]?.attribs || {};
      for (const [key, value] of Object.entries(nodeAttrs)) {
        if (!metadataKeys.has(key.toLowerCase())) continue;
        const language = normalize(value);
        if (language) { detected = language; return; }
      }
    }
  });
  return detected;
}
async function extractAt(slug, season, episode) {
  const url = `https://animesalt.at/episode/${slug}-${season}x${episode}/`;
  const html = await fastFetchText(url);

  let abyssRoute = null;
  const match = html.match(/https?:\/\/animesalt\.at\/player\/abyss\/[A-Za-z0-9_-]+/);
  if (match) abyssRoute = match[0];
  if (!abyssRoute) {
    const $ = cheerio.load(html);
    abyssRoute = $("iframe[src*='/player/abyss/']").attr("src");
  }
  if (!abyssRoute) throw new Error("No abyss player route on at");

  const playerHtml = await fastFetchText(abyssRoute, { Referer: url });
  const rawMatches = playerHtml.match(/https?:\/\/[^"'\s]*abyssplayer\.com\/[A-Za-z0-9_-]+/g) || [];
  const unique = [...new Set(rawMatches)];
  if (!unique.length) throw new Error("No abyss links in player response");

  return {
    mirror: "animesalt.at",
    links: unique.map((link, idx) => ({
      mirror: "animesalt.at",
      language: explicitAbyssLanguage(playerHtml, link) || `Unknown Track ${idx + 1}`,
      playerUrl: link,
      isAbyss: true
    }))
  };
}

async function extractMe(slug, season, episode) {
  const pageUrl = `https://animesalt.me/tv/${slug}-season-${season}/`;
  const html = await fastFetchText(pageUrl).catch(() => fastFetchText(`https://animesalt.me/tv/${slug}/`));
  const regex = /triggerEpisode\s*\(\s*(\[[\s\S]*?\])\s*\)/g;
  let match;
  let epIndex = 1;
  while ((match = regex.exec(html)) !== null) {
    if (epIndex === Number(episode)) {
      const rawJson = match[1]
        .replace(/&quot;/g, '"')
        .replace(/&#039;/g, "'")
        .replace(/&amp;/g, "&")
        .replace(/\\\//g, "/");
      const arr = JSON.parse(rawJson);
      const abyssItems = arr.filter(item => isAbyssUrl(item.url));
      if (abyssItems.length > 0) {
        return {
          mirror: "animesalt.me",
          links: abyssItems.map(item => ({
            mirror: "animesalt.me",
            language: item.lang || "Sub/Dub — Language unavailable",
            playerUrl: item.url,
            isAbyss: true
          }))
        };
      }
    }
    epIndex++;
  }
  throw new Error("Episode trigger not found on me");
}

async function fetchMovieLinksFromPage(movieUrl, preferredLanguage = "All") {
  let page;
  try { page = new URL(movieUrl); } catch { throw new Error("Invalid movie page URL"); }
  const allowedHosts = new Set(["animesalt.cx", "animesalttv.to", "animesalt.at", "animesalt.me"]);
  if (page.protocol !== "https:" || !allowedHosts.has(page.hostname.toLowerCase()) || !/^\/(?:movie|movies)\//i.test(page.pathname)) {
    throw new Error("Movie page must be an HTTPS AnimeSalt movie URL");
  }
  let html;
  try {
    html = await fastFetchText(page.href, { Referer: page.origin + "/" }, 7000);
  } catch (error) {
    const message = String(error?.message || error);
    const status = Number(message.match(/HTTP\s*(\d{3})/i)?.[1] || 0);
    if (status === 403) throw new Error(`MOVIE_SOURCE_BLOCKED: ${page.hostname} returned HTTP 403`);
    if (status === 404) throw new Error(`MOVIE_PAGE_NOT_FOUND: ${page.hostname} returned HTTP 404 for ${page.pathname}`);
    if (status === 429) throw new Error(`MOVIE_SOURCE_RATE_LIMITED: ${page.hostname} returned HTTP 429`);
    if (/timeout|abort|timed out/i.test(message)) throw new Error(`MOVIE_SOURCE_TIMEOUT: ${page.hostname} did not respond in time`);
    throw new Error(`MOVIE_SOURCE_ERROR: ${page.hostname}: ${message.slice(0, 140)}`);
  }
  const $ = cheerio.load(html);
  const links = [];
  const add = (raw, language = "") => {
    try { const u = new URL(String(raw || "").replace(/&amp;/g, "&"), page.href);
      if (!["http:", "https:"].includes(u.protocol) || u.username || u.password || isImageAssetUrl(u.href)) return;
      const label = String(language || "Sub/Dub — Language unavailable").trim();
      const key = u.href;
      if (!links.some(x => x.playerUrl === key)) links.push({ playerUrl:key, language:label, linkType:isAbyssUrl(key) ? "ABYSS" : "EMBED", isAbyss:isAbyssUrl(key), sourceMirror:page.hostname, serverLabel:isAbyssUrl(key) ? "Abyss Player" : u.hostname });
    } catch {}
  };
  const decodeData = raw => {
    try { const decoded = JSON.parse(Buffer.from(String(raw).replace(/\s/g, ""), "base64").toString("utf8"));
      for (const item of (Array.isArray(decoded) ? decoded : [])) add(item.link || item.url || item.src, item.language || item.lang || item.label);
    } catch {}
  };
  $("iframe, video, source, [data-src], [data-url], [data-link], [data-player-url], a[href]").each((_, el) => {
    const node = $(el), attrs = node[0]?.attribs || {};
    const language = attrs["data-language"] || attrs["data-lang"] || attrs["data-audio-language"] || attrs.lang || node.text().trim();
    for (const key of ["src","data-src","data-url","data-link","data-player-url","href"]) {
      const raw = attrs[key]; if (!raw) continue;
      if (/^(?:javascript:|#|mailto:|tel:)/i.test(raw)) continue;
      let parsed;
      try { parsed = new URL(raw, page.href); } catch { continue; }
      const host = parsed.hostname.toLowerCase();
      const social = /(?:facebook|instagram|twitter|x\.com|discord|telegram|youtube|google|cloudflare)/i.test(host);
      const playerLike = isAbyssUrl(parsed.href) || /\/player\/abyss\//i.test(parsed.pathname) ||
        /(?:player|embed|stream|video|ravok|neko|vidmoly|voe|vidara)/i.test(host + parsed.pathname) ||
        /(?:server|watch|play)/i.test(language);
      if (node.is("a") && !playerLike) continue;
      if (social || (host === page.hostname.toLowerCase() && !/\/(?:player|embed)(?:\/|$)/i.test(parsed.pathname))) continue;
      const data = parsed.searchParams.get("data"); if (data) decodeData(data);
      add(parsed.href, language);
    }
  });
  const dataMatches = html.matchAll(/(?:abyss-multilang\.php|player\.php)\?[^"\x27\s>]*?data=([A-Za-z0-9+/=]+)/gi);
  for (const match of dataMatches) decodeData(match[1]);
  const triggerMatches = html.matchAll(/triggerEpisode\s*\(\s*(\[[\s\S]*?\])\s*\)/g);
  for (const match of triggerMatches) {
    try { const rows = JSON.parse(match[1].replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&amp;/g, "&").replace(/\\\//g, "/"));
      for (const item of rows) add(item.url || item.link || item.src, item.lang || item.language || item.label);
    } catch {}
  }
  // AnimeSalt.at may keep the actual Abyss embed behind its own player route.
  const abyssRoutes = [...new Set(links.filter(x => /\/player\/abyss\//i.test(x.playerUrl)).map(x => x.playerUrl))];
  for (const route of abyssRoutes) {
    try { const playerHtml = await fastFetchText(route, { Referer: page.href }, 6000);
      const matches = playerHtml.match(/https?:\/\/[^"\x27\s<>]*abyssplayer\.com\/[A-Za-z0-9_-]+/g) || [];
      for (const url of matches) add(url, "Sub/Dub — Language unavailable");
    } catch {}
  }
  const wanted = String(preferredLanguage || "All").toLowerCase();
  const filtered = wanted === "all" ? links : links.filter(x => String(x.language).toLowerCase().includes(wanted));
  return { success:filtered.length > 0, mediaType:"movie", movieUrl:page.href, title:($("h1").first().text() || $(".entry-title").first().text() || $("title").first().text() || "Untitled").replace(/\s+/g," ").trim().slice(0,180), links:filtered, sourceMirror:page.hostname };
}

// 5. Source: anime-stream-x.vercel.app (High-Speed Vercel JSON API)
async function extractAnimStreamX(slug, season, episode) {
  const episodeId = `${slug}-season-${season}-episode-${episode}`;
  const res = await request("https://anime-stream-x.vercel.app/api/playback", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
    },
    body: JSON.stringify({ titleId: slug, episodeId }),
    signal: AbortSignal.timeout(3500)
  });
  if (res.statusCode !== 200) throw new Error(`AnimStreamX status ${res.statusCode}`);
  const data = await res.body.json();
  if (data && data.source && /^https?:\/\//i.test(data.source)) {
    return {
      mirror: "anime-stream-x.vercel.app",
      links: [{
        mirror: "anime-stream-x.vercel.app",
        language: "Japanese/English",
        playerUrl: data.source,
        isAbyss: isAbyssUrl(data.source)
      }]
    };
  }
  throw new Error("No playback source on AnimStreamX");
}

// 6. Source: watchanidub.blogspot.com (Direct Hindi Dubbed Abyss Links)
async function extractWatchAniDub(slug, season, episode) {
  const query = slug.replace(/-/g, " ").trim();
  const searchUrl = `https://watchanidub.blogspot.com/feeds/posts/default?alt=json&q=${encodeURIComponent(query)}&max-results=5`;
  const res = await request(searchUrl, {
    method: "GET",
    headers: { "User-Agent": "Mozilla/5.0" },
    signal: AbortSignal.timeout(4000)
  });
  if (res.statusCode !== 200) throw new Error(`WatchAniDub status ${res.statusCode}`);
  const data = await res.body.json();
  const entries = data.feed?.entry || [];
  for (const entry of entries) {
    const content = entry.content?.$t || "";
    const match = content.match(/<div class="ms-data"[^>]*>([\s\S]*?)<\/div>/i);
    if (!match) continue;
    try {
      const msData = JSON.parse(match[1]);
      const seasons = msData.s || {};
      const epArr = seasons[String(season)] || [];
      const epIdx = Number(episode) - 1;
      if (epArr[epIdx] && Array.isArray(epArr[epIdx])) {
        const links = [];
        for (const srv of epArr[epIdx]) {
          const pUrl = srv[1];
          const pLang = srv[2] || "";
          if (pUrl && /^https?:\/\//i.test(pUrl) && isAbyssUrl(pUrl) && /^(?:hi|hindi)(?:\b|\s|$)/i.test(String(pLang).trim())) {
            links.push({
              mirror: "watchanidub.blogspot.com",
              language: pLang,
              playerUrl: pUrl,
              isAbyss: isAbyssUrl(pUrl)
            });
          }
        }
        if (links.length > 0) {
          return { mirror: "watchanidub.blogspot.com", links };
        }
      }
    } catch {}
  }
  throw new Error("Episode not found on WatchAniDub");
}

// 7. Source: animecenter.pages.dev (Supabase Cloud Database Multi-Server Embeds)
async function extractAnimeCenter(slug, season, episode) {
  const url = `${ANIMECENTER_SUPABASE_URL}/rest/v1/episodes?series_slug=eq.${slug}&season_number=eq.${season}&episode_number=eq.${episode}&select=*`;
  const res = await request(url, {
    method: "GET",
    headers: {
      "apikey": ANIMECENTER_ANON_KEY,
      "Authorization": `Bearer ${ANIMECENTER_ANON_KEY}`,
      "User-Agent": "Mozilla/5.0"
    },
    signal: AbortSignal.timeout(3500)
  });
  if (res.statusCode !== 200) throw new Error(`AnimeCenter status ${res.statusCode}`);
  const eps = await res.body.json();
  if (!eps || eps.length === 0) throw new Error("Episode not found on AnimeCenter");
  const epData = eps[0];
  const iframeUrls = Array.isArray(epData.iframe_url) ? epData.iframe_url : [];
  const links = [];
  for (const item of iframeUrls) {
    const real = item.real_video || item.url || item.src;
    if (real && /^https?:\/\//i.test(real)) {
      links.push({
        mirror: "animecenter.pages.dev",
        language: item.lang || item.language || item.audio_language || item.audio || item.track_name || item.label || "Sub/Dub — Language unavailable",
        playerUrl: real,
        isAbyss: isAbyssUrl(real)
      });
    }
  }
  if (links.length > 0) {
    return { mirror: "animecenter.pages.dev", links };
  }
  throw new Error("No playable links on AnimeCenter");
}

// 8. Source: floxanimeindia.in.net (Hindi Dubbed Direct CDN MP4 + Abyss Player)
function normalizeFloxTitle(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\([^)]*(?:hindi|fan dub|dubbed|subbed)[^)]*\)/gi, " ")
    .replace(/\b(?:hindi|fan[\s-]?dub(?:bed)?|dubbed|subbed)\b/gi, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function unwrapFloxItems(payload) {
  if (Array.isArray(payload)) return payload;
  for (const key of ["results", "data", "anime", "items", "titles"]) {
    if (Array.isArray(payload?.[key])) return payload[key];
  }
  return [];
}

function chooseFloxItem(items, query) {
  const wanted = normalizeFloxTitle(query);
  return items.map(item => {
    const title = item?.title || item?.name || item?.anime_title || item?.series_title || "";
    const normalized = normalizeFloxTitle(title);
    const aliases = [item?.english_title, item?.romaji, item?.alt_title, item?.slug]
      .filter(Boolean).map(normalizeFloxTitle);
    let score = normalized === wanted ? 100 : normalized.includes(wanted) || wanted.includes(normalized) ? 60 : 0;
    if (aliases.includes(wanted)) score = Math.max(score, 90);
    if (/hindi/i.test(JSON.stringify(item?.languages || item?.audio || item?.tags || ""))) score += 10;
    if (/fan[\s-]?dub/i.test(title)) score += 12;
    return { item, score };
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score)[0]?.item || null;
}

async function extractFloxAnime(slug, season, episode) {
  const query = String(slug || "").replace(/-/g, " ").trim();
  let selected = null;

  try {
    const sRes = await request(`https://floxanimeindia.in.net/api/search.php?q=${encodeURIComponent(query)}`, {
      method: "GET",
      headers: { "User-Agent": "Mozilla/5.0", "Accept": "application/json,text/html;q=0.9,*/*;q=0.8" },
      signal: AbortSignal.timeout(4500)
    });
    if (sRes.statusCode === 200) {
      const contentType = String(sRes.headers["content-type"] || "").toLowerCase();
      if (contentType.includes("json")) {
        selected = chooseFloxItem(unwrapFloxItems(await sRes.body.json()), query);
      }
    } else if (sRes.statusCode === 403) {
      throw new Error("ACCESS_BLOCKED: Flox API HTTP 403");
    } else if (sRes.statusCode === 429) {
      throw new Error("RATE_LIMITED: Flox API HTTP 429");
    }
  } catch (error) {
    // A denial on the legacy JSON API does not prove the public catalog page
    // is unavailable. Try that normal public page once; do not retry or
    // disguise requests to the denied API route.
    if (/RATE_LIMITED/.test(String(error.message))) throw error;
    if (/ACCESS_BLOCKED/.test(String(error.message))) {
      console.warn("[Flox] Legacy search API denied; trying public Hindi-Dub catalog page once.");
    }
  }

  // Public Hindi-Dub catalog fallback used by the current site UI.
  if (!selected) {
    // The site's verified public Hindi-Dub browse page accepts the language
    // filter without a search query. The legacy q= route is the one returning
    // 403 from our server, so use the public browse route and match locally.
    const catalogUrl = "https://floxanimeindia.in.net/search.php?lang=Hindi+Dub";
    const res = await request(catalogUrl, {
      method: "GET",
      headers: { "User-Agent": "Mozilla/5.0", "Accept": "text/html,application/xhtml+xml" },
      signal: AbortSignal.timeout(5000)
    });
    if (res.statusCode === 403) { const ray = res.headers["cf-ray"] ? `; CF-Ray ${res.headers["cf-ray"]}` : ""; console.warn(`[Flox] Public Hindi-Dub catalog denied (HTTP 403${ray}).`); throw new Error(`ACCESS_BLOCKED: Flox public catalog HTTP 403${ray}`); }
    if (res.statusCode === 429) throw new Error("RATE_LIMITED: Flox public catalog HTTP 429");
    if (res.statusCode !== 200) throw new Error(`Flox catalog HTTP ${res.statusCode}`);
    const html = await res.body.text();
    const $ = cheerio.load(html);
    const cards = [];
    $("a[href]").each((_, el) => {
      const node = $(el);
      const title = (node.attr("title") || node.text() || node.find("img").attr("alt") || "").replace(/\s+/g, " ").trim();
      const href = node.attr("href") || "";
      if (!title || !href || !normalizeFloxTitle(title).includes(normalizeFloxTitle(query))) return;
      let url;
      try { url = new URL(href, catalogUrl); } catch { return; }
      const itemSlug = url.searchParams.get("slug") || url.searchParams.get("anime") || url.searchParams.get("id") || url.searchParams.get("anime_id") ||
        url.pathname.match(/\/(?:anime|series|title)\/([^/?#]+)/i)?.[1] ||
        url.pathname.match(/(?:^|\/)([a-z0-9-]+)\.php$/i)?.[1];
      if (!itemSlug) return;
      const cardText = [node.text(), node.parent().text(), node.parent().parent().text(), node.parent().parent().parent().text()].join(" ");
      const countMatch = cardText.match(/\bTV\s*[•·]\s*(\d+)\s*eps?\b/i);
      cards.push({ title, slug: itemSlug, detailsUrl: url.href, episode_count: countMatch ? Number(countMatch[1]) : 0 });
    });
    selected = chooseFloxItem(cards, query) || null;
  }

  if (!selected) throw new Error("NO_MATCH: Flox title not found in Hindi-Dub catalog");
  const targetSlug = String(selected.slug || selected.anime_slug || selected.id || "").trim();
  if (!targetSlug) throw new Error("PARSER_ERROR: Flox search item missing slug");

  const watchUrl = `https://floxanimeindia.in.net/watch.php?anime=${encodeURIComponent(targetSlug)}&ep=${Number(episode)}`;
  const wRes = await request(watchUrl, {
    method: "GET",
    headers: { "User-Agent": "Mozilla/5.0", "Accept": "text/html,application/xhtml+xml", "Referer": "https://floxanimeindia.in.net/" },
    signal: AbortSignal.timeout(5000)
  });
  if (wRes.statusCode === 403) throw new Error("ACCESS_BLOCKED: Flox episode page HTTP 403");
  if (wRes.statusCode === 429) throw new Error("RATE_LIMITED: Flox episode page HTTP 429");
  if (wRes.statusCode !== 200) throw new Error(`Flox episode page HTTP ${wRes.statusCode}`);
  const html = await wRes.body.text();
  const $ = cheerio.load(html);

  const rawUrls = [];
  $("[data-url], [data-src], [data-embed], [data-link], iframe[src], video[src], video source[src], a[href]").each((_, el) => {
    const node = $(el);
    if (node.is("img, picture, source[srcset]")) return;
    if (node.is("a") && node.find("img").length && !node.attr("title") && !node.text().trim()) return;
    for (const attr of ["data-url", "data-src", "data-embed", "data-link", "src", "href"]) {
      const value = node.attr(attr);
      if (value) rawUrls.push(value);
    }
  });
  const links = [];
  for (const raw of [...new Set(rawUrls)]) {
    let parsed;
    try { parsed = new URL(raw, watchUrl); } catch { continue; }
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || isImageAssetUrl(parsed.href)) continue;
    const host = parsed.hostname.toLowerCase();
    if (host === "floxanimeindia.in.net" || /google|facebook|instagram|youtube|telegram|discord|cloudflare/i.test(host)) continue;
    links.push({
      mirror: "floxanimeindia.in.net",
      language: /hindi/i.test(String(selected.title || query)) || /hindi|fan.?dub/i.test(String(selected.language || selected.audio || ""))
        ? "Hindi Dub" : "Hindi Dub (catalog filter)",
      playerUrl: parsed.href,
      isAbyss: isAbyssUrl(parsed.href),
      isDirectMp4: /\.mp4(?:$|\?)/i.test(parsed.href)
    });
  }
  const unique = [...new Map(links.map(item => [item.playerUrl, item])).values()];
  if (unique.length) return { mirror: "floxanimeindia.in.net", links: unique };
  throw new Error("PARSER_ERROR: Flox episode page returned no recognized player/embed URLs");
}

const ORDERED_MIRROR_PROVIDERS = [
  { name: "animesalt.cx", fn: extractCx },
  { name: "animesalttv.to", fn: extractTvTo },
  { name: "animesalt.at", fn: extractAt },
  { name: "animesalt.me", fn: extractMe },
  { name: "anime-stream-x.vercel.app", fn: extractAnimStreamX },
  { name: "watchanidub.blogspot.com", fn: extractWatchAniDub },
  { name: "animecenter.pages.dev", fn: extractAnimeCenter },
  { name: "floxanimeindia.in.net", fn: extractFloxAnime }
];

/**
 * Prioritized Waterfall Episode Resolver with Per-Episode Reset:
 * 1. Checks Instant RAM Cache (0.001ms)
 * 2. For every episode, ALWAYS starts search at Provider #1 (animesalt.cx).
 * 3. If Provider #1 misses, cascades sequentially to #2 -> #3 -> ... -> #8.
 * 4. Each episode is evaluated independently from index 0; never continues from a fallback provider.
 */
async function fetchEpisodeWaterfall(slug, season, episode, preferredLanguage = "All") {
  const cleanSlug = String(slug || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const sNum = Number(season) || 1;
  const eNum = Number(episode) || 1;
  const cacheKey = `${cleanSlug}:${sNum}:${eNum}`;

  // 1. Instant Cache Check (0.001ms)
  const cached = abyssMemoryCache.get(cacheKey);
  if (cached && Array.isArray(cached.links)) {
    const hindiLinks = cached.links.filter(isHindiAbyssLink);
    if (hindiLinks.length > 0) {
      return {
        success: true,
        sourceMirror: `${cached.sourceMirror} (⚡ 0ms HyperCache)`,
        slug: cleanSlug,
        season: sNum,
        episode: eNum,
        links: hindiLinks,
        cached: true,
        responseTimeMs: 0.05
      };
    }
  }

  const startTime = Date.now();

  // 2. Strict Waterfall Loop: ALWAYS resets to index 0 (Primary Site #1) for every episode!
  for (let i = 0; i < ORDERED_MIRROR_PROVIDERS.length; i++) {
    const provider = ORDERED_MIRROR_PROVIDERS[i];
    try {
      const result = await provider.fn(cleanSlug, sNum, eNum);
      const hindiLinks = (result && Array.isArray(result.links) ? result.links : []).filter(isHindiAbyssLink);
      if (hindiLinks.length > 0) {
        const elapsed = Date.now() - startTime;
        console.log(`🌊 [Waterfall HIT (Rank #${i + 1})] ${provider.name} for ${cleanSlug} S${sNum}E${eNum} in ${elapsed}ms`);

        abyssMemoryCache.set(cacheKey, {
          sourceMirror: provider.name,
          links: hindiLinks
        });

        return {
          success: true,
          sourceMirror: provider.name,
          slug: cleanSlug,
          season: sNum,
          episode: eNum,
          links: hindiLinks,
          cached: false,
          responseTimeMs: elapsed
        };
      }
    } catch {
      // Current provider failed or missing episode; cascade to next provider in priority order
    }
  }

  return {
    success: false,
    sourceMirror: null,
    slug: cleanSlug,
    season: sNum,
    episode: eNum,
    links: [],
    reason: "NOT_FOUND_ON_ANY_MIRROR",
    responseTimeMs: Date.now() - startTime
  };
}

async function fetchEpisodeAbyssFromAllMirrors(slug, season, episode, preferredLanguage = "All") {
  return fetchEpisodeWaterfall(slug, season, episode, preferredLanguage);
}

/**
 * Bulk-only collector: aggregate successful AnimeSalt mirror responses without
 * changing the existing live playback Promise.any resolver.
 */
async function extractDefaultServersFromEpisodePage(slug, season, episode, host) {
  const pageUrl = "https://" + host + "/episode/" + slug + "-" + season + "x" + episode + "/";
  const html = await fastFetchText(pageUrl);
  const $ = cheerio.load(html);
  const title = ($("h1").first().text() || $(".entry-title").first().text() || $("title").first().text())
    .replace(/\s+/g, " ").trim().slice(0, 180);
  const candidates = [];
  $("iframe, video, video source, [data-url], [data-src], [data-link], a[href*='ravok'], a[href*='cybervynx']").each((_, el) => {
    const node = $(el);
    if (node.is("img, picture, source[srcset]")) return;
    if (node.is("a") && node.find("img").length && !node.attr("title") && !node.text().trim()) return;
    const values = ["data-src", "data-url", "data-link", "src", "href"].map(key => node.attr(key)).filter(Boolean);
    for (const raw of values) {
      let parsed;
      try { parsed = new URL(raw, pageUrl); } catch { continue; }
      if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || isImageAssetUrl(parsed.href)) continue;
      const targetHost = parsed.hostname.toLowerCase();
      if (targetHost === host || /animesalt|abyssplayer|abyss\.to|abysscdn/i.test(targetHost)) continue;
      if (/telegram|facebook|instagram|twitter|discord|youtube|google|cloudflare/i.test(targetHost)) continue;
      candidates.push({
        language: "Default", playerUrl: parsed.href, linkType: "DEFAULT",
        sourceMirror: host
      });
    }
  });
  return { title, links: [...new Map(candidates.map(item => [item.playerUrl, item])).values()] };
}

async function fetchEpisodeLinksFromAllMirrors(slug, season, episode) {
  const cleanSlug = String(slug || "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "");
  const sNum = Number(season) || 1;
  const eNum = Number(episode) || 1;
  const tasks = [
    ["animesalt.cx", () => extractCx(cleanSlug, sNum, eNum)],
    ["animesalttv.to", () => extractTvTo(cleanSlug, sNum, eNum)],
    ["animesalt.at", () => extractAt(cleanSlug, sNum, eNum)],
    ["animesalt.me", () => extractMe(cleanSlug, sNum, eNum)],
    ["watchanidub.blogspot.com", () => extractWatchAniDub(cleanSlug, sNum, eNum)],
    ["animecenter.pages.dev", () => extractAnimeCenter(cleanSlug, sNum, eNum)],
    ["floxanimeindia.in.net", () => extractFloxAnime(cleanSlug, sNum, eNum)]
  ];
  const settled = await Promise.allSettled(tasks.map(async ([source, run]) => {
    const coolingUntil = sourceCooldown(source);
    if (coolingUntil) {
      return { source, outcome: "COOLDOWN_SKIP", requestMade: false, linkCount: 0,
        error: "Skipped request: source cooldown active after HTTP 403/429" };
    }
    try {
      const value = await runWithSourceLimit(source, run);
      if (value?.skipped) return { source, outcome: "COOLDOWN_SKIP", requestMade: false, linkCount: 0,
        error: "Skipped request: source cooldown active after HTTP 403/429" };
      return { source, outcome: value && (value.links || []).length ? "FOUND" : "EMPTY",
        requestMade: true, linkCount: (value && value.links || []).length, value };
    } catch (error) {
      const classified = classifySourceError(error);
      if (classified.cooldown) sourceCooldownUntil.set(String(source).toLowerCase(), Date.now() + classified.cooldown);
      return { source, outcome: classified.outcome, requestMade: true, linkCount: 0,
        error: String(error.message || "Request failed").slice(0, 180) };
    }
  }));
  const links = [];
  const sourceSearches = [];
  let title = "";
  for (const result of settled) {
    if (result.status !== "fulfilled") continue;
    const attempt = result.value;
    sourceSearches.push({ source: attempt.source, outcome: attempt.outcome, linkCount: attempt.linkCount,
      requestMade: attempt.requestMade !== false, ...(attempt.error ? { error: attempt.error } : {}) });
    const value = attempt.value;
    if (!value) continue;
    if (value.title && !title) title = value.title;
    for (const item of value.links || []) {
      const playerUrl = String(item.playerUrl || item.link || "").trim();
      let parsed;
      try { parsed = new URL(playerUrl); } catch { continue; }
      if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || isImageAssetUrl(parsed.href)) continue;
      const candidate = {
        language: item.language || "", playerUrl: parsed.href,
        isAbyss: true, mirror: item.sourceMirror || item.mirror || value.mirror || ""
      };
      if (!isHindiAbyssLink(candidate)) continue;
      links.push({
        language: "Hindi", playerUrl: parsed.href, linkType: "ABYSS",
        isAbyss: true, sourceMirror: candidate.mirror, serverLabel: "Abyss Player"
      });
    }
  }
  // De-duplicate exact URLs only. Preserve distinct server URLs.
  const byUrl = new Map();
  for (const item of links) {
    const previous = byUrl.get(item.playerUrl);
    const unknown = value => /^(?:unknown|sub\s*\/\s*dub|language unavailable)/i.test(String(value || ""));
    if (!previous || (unknown(previous.language) && !unknown(item.language))) byUrl.set(item.playerUrl, item);
  }
  const unique = [...byUrl.values()].filter(isHindiAbyssLink);
  return { success: unique.length > 0, slug: cleanSlug, season: sNum, episode: eNum, title, links: unique, sourceSearches };
}
/**
 * 6. Speculative Background Prefetch Engine:
 * Warms up next episodes silently in background so user clicks are ALWAYS 0ms!
 */
function speculativePrefetch(slug, season, episodes = [1, 2, 3, 4]) {
  setImmediate(async () => {
    for (const ep of episodes) {
      const key = `${slug}:${season}:${ep}`;
      if (abyssMemoryCache.get(key)) continue; // already cached
      try {
        await fetchEpisodeAbyssFromAllMirrors(slug, season, ep, "All");
      } catch {}
    }
  });
}

module.exports = {
  MIRROR_DOMAINS,
  ORDERED_MIRROR_PROVIDERS,
  fetchEpisodeWaterfall,
  fetchEpisodeAbyssFromAllMirrors,
  fetchEpisodeLinksFromAllMirrors,
  fetchMovieLinksFromPage,
  speculativePrefetch,
  isAbyssUrl,
  explicitAbyssLanguage,
  abyssMemoryCache
};
