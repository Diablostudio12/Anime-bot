"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { fetch } = require("undici");

const MIRRORS = ["animesalt.cx", "animesalttv.to", "animesalt.at", "animesalt.me"];
const ANIMECENTER_SUPABASE_URL = "https://hamddjtjxrwftckocqno.supabase.co";
const ANIMECENTER_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhhbWRkanRqeHJ3ZnRja29jcW5vIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU2MjEzOTksImV4cCI6MjA5MTE5NzM5OX0.Rc7kezQo7pPvd_W66Au9h1dnqPpDSUl_SfsYuqJ4JQc";
const CACHE_FILE = path.join(__dirname, "ryvan-data", "series-cache.json");

// In-memory cache for instant 0ms responses
const seriesMemoryCache = new Map();

// Initialize disk cache
try {
  if (fs.existsSync(CACHE_FILE)) {
    const raw = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
    for (const [k, v] of Object.entries(raw)) {
      seriesMemoryCache.set(k, v);
    }
  }
} catch (e) {
  console.warn("⚠️ Could not load series cache from disk:", e.message);
}

function saveSeriesCache() {
  try {
    const obj = {};
    for (const [k, v] of seriesMemoryCache.entries()) {
      obj[k] = v;
    }
    const temp = `${CACHE_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(obj, null, 2), "utf8");
    fs.renameSync(temp, CACHE_FILE);
  } catch {}
}

function getFetchUrl(targetUrl) {
  const proxy = process.env.CF_PROXY_URL ? process.env.CF_PROXY_URL.trim().replace(/\/$/, "") : "";
  if (proxy && /^https?:\/\//i.test(proxy)) {
    return `${proxy}?url=${encodeURIComponent(targetUrl)}`;
  }
  return targetUrl;
}

/**
 * Discovers the exact seasons and episodes for an anime from AnimeSalt mirrors.
 * @param {string} query - Anime name or slug (e.g. "Solo Leveling" or "solo-leveling")
 * @returns {Promise<object>} Discovery result with seasons and episodes
 */
async function discoverAnimeSeries(query) {
  const clean = String(query || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!clean) return { found: false, slug: "" };

  // Check RAM cache first
  if (seriesMemoryCache.has(clean)) {
    return { ...seriesMemoryCache.get(clean), cached: true };
  }

  let targetSlug = clean;

  for (const host of MIRRORS) {
    try {
      const seriesUrl = `https://${host}/series/${targetSlug}/`;
      let res = await fetch(getFetchUrl(seriesUrl), {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
        signal: AbortSignal.timeout(4000)
      });

      // If direct slug 404s, try search query
      if (res.status === 404) {
        const searchUrl = `https://${host}/?s=${encodeURIComponent(query)}`;
        const searchRes = await fetch(getFetchUrl(searchUrl), {
          headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
          signal: AbortSignal.timeout(4000)
        });
        if (searchRes.ok) {
          const sHtml = await searchRes.text();
          const match = sHtml.match(/\/series\/([a-z0-9-]+)\/?/i);
          if (match && match[1]) {
            targetSlug = match[1];
            res = await fetch(getFetchUrl(`https://${host}/series/${targetSlug}/`), {
              headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
              signal: AbortSignal.timeout(4000)
            });
          }
        }
      }

      if (!res.ok) continue;

      const html = await res.text();
      const epRegex = new RegExp(`/episode/${targetSlug}-(\\d+)x(\\d+)`, "gi");
      let m;
      const seasonMap = {};

      while ((m = epRegex.exec(html)) !== null) {
        const s = Number(m[1]);
        const ep = Number(m[2]);
        if (!seasonMap[s]) seasonMap[s] = new Set();
        seasonMap[s].add(ep);
      }

      const seasons = Object.keys(seasonMap).map(Number).sort((a, b) => a - b);
      if (seasons.length === 0) continue;

      let totalEps = 0;
      const episodesBySeason = {};
      for (const s of seasons) {
        const epList = [...seasonMap[s]].sort((a, b) => a - b);
        episodesBySeason[s] = epList;
        totalEps += epList.length;
      }

      const title = targetSlug.replace(/-/g, " ").replace(/\b\w/g, c => c.toUpperCase());
      const result = {
        found: true,
        mediaType: "series",
        slug: targetSlug,
        title,
        mirror: host,
        seasons,
        totalEpisodes: totalEps,
        episodesBySeason
      };

      // Save to memory and disk cache
      seriesMemoryCache.set(clean, result);
      seriesMemoryCache.set(targetSlug, result);
      saveSeriesCache();

      return result;
    } catch {}
  }

  // Movies are independent titles, not seasons; check their routes before legacy catalogs.
  try {
    const movieResult = await discoverAnimeMovie(query);
    if (movieResult && movieResult.found) {
      seriesMemoryCache.set(clean, movieResult); seriesMemoryCache.set(movieResult.slug, movieResult); saveSeriesCache();
      return movieResult;
    }
  } catch {}

  // 2. Fallback: Search FloxAnimeIndia (Hindi Dubbed & Subbed Anime)
  try {
    const floxResult = await discoverFloxAnime(query);
    if (floxResult && floxResult.found) {
      seriesMemoryCache.set(clean, floxResult);
      seriesMemoryCache.set(floxResult.slug, floxResult);
      saveSeriesCache();
      return floxResult;
    }
  } catch {}

  // 3. Fallback: Search WatchAniDub (Curated Hindi Dubbed Anime)
  try {
    const wadResult = await discoverWatchAniDub(query);
    if (wadResult && wadResult.found) {
      seriesMemoryCache.set(clean, wadResult);
      seriesMemoryCache.set(wadResult.slug, wadResult);
      saveSeriesCache();
      return wadResult;
    }
  } catch {}

  // 4. Fallback: Search AnimeCenter (Supabase Cloud Database)
  try {
    const acResult = await discoverAnimeCenter(query);
    if (acResult && acResult.found) {
      seriesMemoryCache.set(clean, acResult);
      seriesMemoryCache.set(acResult.slug, acResult);
      saveSeriesCache();
      return acResult;
    }
  } catch {}

  return { found: false, slug: clean };
}

async function discoverAnimeMovie(query) {
  const clean = String(query || "").trim();
  const slug = clean.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!slug) return { found: false, slug: "", diagnostic: { reason: "EMPTY_QUERY", hosts: [] } };

  const cheerio = require("cheerio");
  const normalize = value => String(value || "").toLowerCase()
    .replace(/&amp;/g, "&").replace(/[^a-z0-9]+/g, " ").trim();
  const wanted = normalize(clean);
  const hosts = [];
  const addStatus = (host, phase, status, detail = "") => {
    const record = hosts.find(x => x.host === host);
    if (record) record.checks.push({ phase, status, detail });
    else hosts.push({ host, checks: [{ phase, status, detail }] });
  };
  const statusOf = error => {
    const message = String(error?.message || error || "");
    const match = message.match(/HTTP\s*(\d{3})/i);
    if (match) return \`HTTP_\${match[1]}\`;
    if (/timeout|timed out|abort/i.test(message)) return "TIMEOUT";
    return "ERROR";
  };
  const scoreTitle = (title, url) => {
    const titleNorm = normalize(title);
    const pathSlug = normalize(new URL(url).pathname.split("/").filter(Boolean).pop());
    if (titleNorm === wanted || pathSlug === wanted) return 100;
    if (titleNorm && (titleNorm.includes(wanted) || wanted.includes(titleNorm))) return 75;
    if (pathSlug && (pathSlug.includes(wanted) || wanted.includes(pathSlug))) return 70;
    const wantedWords = wanted.split(/\s+/).filter(x => x.length > 1);
    const titleWords = new Set((titleNorm + " " + pathSlug).split(/\s+/));
    const overlap = wantedWords.filter(x => titleWords.has(x)).length;
    return wantedWords.length ? Math.round((overlap / wantedWords.length) * 60) : 0;
  };

  for (const host of MIRRORS) {
    const candidates = new Map();
    const add = (value, title = "", phase = "catalog") => {
      try {
        const u = new URL(String(value || ""), \`https://\${host}/\`);
        if (u.protocol !== "https:" || u.hostname.toLowerCase() !== host ||
            !/^\/(?:movie|movies)\//i.test(u.pathname)) return;
        u.hash = "";
        const url = u.href.replace(/\/?$/, "/");
        const key = url.toLowerCase();
        const label = String(title || "").replace(/\s+/g, " ").trim();
        const previous = candidates.get(key);
        if (!previous || (!previous.title && label)) candidates.set(key, { url, title: label, phase });
      } catch {}
    };

    add(\`/movie/\${slug}/\`, clean, "direct-slug");
    add(\`/movies/\${slug}/\`, clean, "direct-slug");

    const searchUrl = \`https://\${host}/?s=\${encodeURIComponent(clean)}\`;
    try {
      const res = await fetch(getFetchUrl(searchUrl), {
        headers: { "User-Agent": "Mozilla/5.0", "Accept": "text/html,application/xhtml+xml" },
        signal: AbortSignal.timeout(5500)
      });
      addStatus(host, "search", \`HTTP_\${res.status}\`);
      if (res.ok) {
        const html = await res.text();
        const $ = cheerio.load(html);
        $("a[href]").each((_, el) => {
          const node = $(el);
          const parentText = [node.text(), node.attr("title"), node.find("img").attr("alt"),
            node.parent().text(), node.parent().parent().text()].filter(Boolean).join(" ");
          add(node.attr("href"), parentText, "search-result");
        });
        $("[data-url], [data-href], [data-link]").each((_, el) => {
          const node = $(el);
          add(node.attr("data-url") || node.attr("data-href") || node.attr("data-link"),
            node.text() || node.attr("title"), "search-data-link");
        });
      }
    } catch (error) {
      addStatus(host, "search", statusOf(error), String(error?.message || error).slice(0, 120));
    }

    const sitemapPaths = [
      "/wp-sitemap-posts-movie-1.xml",
      "/wp-sitemap-posts-movies-1.xml",
      "/sitemap-movies.xml",
      "/movie-sitemap.xml",
      "/sitemap_index.xml",
      "/wp-sitemap.xml",
      "/sitemap.xml"
    ];
    for (const sitemapPath of sitemapPaths) {
      try {
        const res = await fetch(getFetchUrl(\`https://\${host}\${sitemapPath}\`), {
          headers: { "User-Agent": "Mozilla/5.0", "Accept": "application/xml,text/xml,*/*" },
          signal: AbortSignal.timeout(3500)
        });
        addStatus(host, \`sitemap:\${sitemapPath}\`, \`HTTP_\${res.status}\`);
        if (!res.ok) continue;
        const xml = (await res.text()).replace(/&amp;/g, "&");
        for (const match of xml.matchAll(/<loc>\s*([^<]+)\s*<\/loc>/gi)) {
          const loc = match[1].trim();
          if (/sitemap/i.test(loc) && !/movie/i.test(loc) && sitemapPath !== "/sitemap.xml" &&
              sitemapPath !== "/sitemap_index.xml" && sitemapPath !== "/wp-sitemap.xml") continue;
          add(loc, "", "sitemap");
        }
      } catch (error) {
        addStatus(host, \`sitemap:\${sitemapPath}\`, statusOf(error), String(error?.message || error).slice(0, 100));
      }
    }

    const ranked = [...candidates.values()]
      .map(item => ({ ...item, score: scoreTitle(item.title, item.url) }))
      .filter(item => item.score >= 55)
      .sort((a, b) => b.score - a.score);

    for (const candidate of ranked.slice(0, 8)) {
      try {
        const res = await fetch(getFetchUrl(candidate.url), {
          headers: { "User-Agent": "Mozilla/5.0", "Accept": "text/html,application/xhtml+xml", "Referer": \`https://\${host}/\` },
          signal: AbortSignal.timeout(5500)
        });
        addStatus(host, \`movie-page:\${new URL(candidate.url).pathname}\`, \`HTTP_\${res.status}\`);
        if (!res.ok) continue;
        const html = await res.text();
        const $ = cheerio.load(html);
        const title = ($("h1").first().text() || $(".entry-title").first().text() ||
          $("meta[property='og:title']").attr("content") || $("title").first().text() ||
          candidate.title || slugToCleanTitle(new URL(candidate.url).pathname.split("/").filter(Boolean).pop()))
          .replace(/\s+/g, " ").trim().replace(/\s*[|–-]\s*AnimeSalt.*$/i, "").slice(0, 180);
        const finalScore = scoreTitle(title, candidate.url);
        if (finalScore < 55) {
          addStatus(host, "title-validation", "TITLE_MISMATCH", title.slice(0, 100));
          continue;
        }
        return {
          found: true, mediaType: "movie",
          slug: new URL(candidate.url).pathname.split("/").filter(Boolean).pop(),
          title, mirror: host, movieUrl: candidate.url,
          seasons: [], totalEpisodes: 0, episodesBySeason: {}, totalMovies: 1,
          diagnostic: { reason: "FOUND", hosts }
        };
      } catch (error) {
        addStatus(host, \`movie-page:\${new URL(candidate.url).pathname}\`, statusOf(error),
          String(error?.message || error).slice(0, 120));
      }
    }
  }

  const checks = hosts.flatMap(x => x.checks);
  const blocked = checks.filter(x => x.status === "HTTP_403" || x.status === "HTTP_429");
  const timeouts = checks.filter(x => x.status === "TIMEOUT");
  const serverErrors = checks.filter(x => /^HTTP_5/.test(x.status));
  const successfulPages = checks.filter(x => x.status === "HTTP_200").length;
  const all404 = checks.length > 0 && checks.every(x => x.status === "HTTP_404");
  let reason = "NO_MATCH";
  if (blocked.length && !successfulPages) reason = "ALL_MIRRORS_BLOCKED_OR_RATE_LIMITED";
  else if (all404) reason = "ALL_MIRRORS_RETURNED_404";
  else if (timeouts.length && !successfulPages) reason = "MIRROR_TIMEOUT";
  else if (serverErrors.length && !successfulPages) reason = "UPSTREAM_ERROR";
  else if (blocked.length || timeouts.length || serverErrors.length) reason = "PARTIAL_MIRROR_FAILURE";
  return { found: false, slug, diagnostic: { reason, hosts } };
}

function normalizeFloxTitle(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\([^)]*(?:hindi|fan dub|dubbed|subbed)[^)]*\)/gi, " ")
    .replace(/\b(?:hindi|fan[\s-]?dub(?:bed)?|dubbed|subbed)\b/gi, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function unwrapFloxSearchResults(payload) {
  if (Array.isArray(payload)) return payload;
  for (const key of ["results", "data", "anime", "items", "titles"]) {
    if (Array.isArray(payload?.[key])) return payload[key];
  }
  return [];
}

function pickFloxSearchResult(items, query) {
  const wanted = normalizeFloxTitle(query);
  if (!wanted) return null;
  const scored = items.map(item => {
    const title = item?.title || item?.name || item?.anime_title || item?.series_title || "";
    const normalized = normalizeFloxTitle(title);
    const aliases = [item?.english_title, item?.romaji, item?.alt_title, item?.slug]
      .filter(Boolean).map(normalizeFloxTitle);
    let score = normalized === wanted ? 100 : normalized.includes(wanted) || wanted.includes(normalized) ? 65 : 0;
    if (aliases.includes(wanted)) score = Math.max(score, 90);
    const languageText = JSON.stringify(item?.languages || item?.audio || item?.tags || item?.type || "").toLowerCase();
    if (/hindi/.test(languageText)) score += 15;
    if (/fan.?dub/.test(title.toLowerCase())) score += 10;
    return { item, score, title, normalized };
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
  return scored[0]?.item || null;
}

async function discoverFloxAnime(query) {
  const clean = String(query || "").replace(/-/g, " ").trim();
  if (!clean) return null;

  let selected = null;
  // Legacy JSON endpoint, but match the requested title rather than blindly taking result[0].
  try {
    const searchUrl = `https://floxanimeindia.in.net/api/search.php?q=${encodeURIComponent(clean)}`;
    const res = await fetch(searchUrl, {
      headers: { "User-Agent": "Mozilla/5.0", "Accept": "application/json,text/html;q=0.9,*/*;q=0.8" },
      signal: AbortSignal.timeout(4500)
    });
    if (res.ok) {
      const contentType = String(res.headers.get("content-type") || "").toLowerCase();
      if (contentType.includes("json")) {
        selected = pickFloxSearchResult(unwrapFloxSearchResults(await res.json()), clean);
      }
    }
  } catch {}

  // Current public catalog exposes a Hindi-Dub filter. Use it as a metadata fallback
  // when the old API endpoint is retired; this is a normal public page, not a proxy.
  if (!selected) {
    try {
      const catalogUrl = `https://floxanimeindia.in.net/search.php?lang=Hindi+Dub&q=${encodeURIComponent(clean)}`;
      const res = await fetch(catalogUrl, {
        headers: { "User-Agent": "Mozilla/5.0", "Accept": "text/html,application/xhtml+xml" },
        signal: AbortSignal.timeout(5000)
      });
      if (res.ok) {
        const html = await res.text();
        const $ = require("cheerio").load(html);
        const cards = [];
        $("a[href]").each((_, el) => {
          const node = $(el);
          const title = (node.attr("title") || node.text() || node.find("img").attr("alt") || "").replace(/\s+/g, " ").trim();
          const href = node.attr("href") || "";
          if (!title || !href || !normalizeFloxTitle(title).includes(normalizeFloxTitle(clean))) return;
          const url = new URL(href, catalogUrl);
          const slug = url.searchParams.get("slug") || url.searchParams.get("anime") ||
            url.pathname.match(/\/(?:anime|series|title)\/([^/?#]+)/i)?.[1] ||
            url.pathname.match(/(?:^|\/)([a-z0-9-]+)\.php$/i)?.[1];
          const cardText = [node.text(), node.parent().text(), node.parent().parent().text(), node.parent().parent().parent().text()].join(" ");
          const countMatch = cardText.match(/\bTV\s*[•·]\s*(\d+)\s*eps?\b/i);
          if (slug) cards.push({ title, slug, detailsUrl: url.href, episode_count: countMatch ? Number(countMatch[1]) : 0, catalogUrl, source: "Hindi-Dub catalog" });
        });
        selected = pickFloxSearchResult(cards, clean) || cards[0] || null;
      }
    } catch {}
  }

  if (!selected) return null;
  const slug = String(selected.slug || selected.anime_slug || selected.id || "").trim();
  if (!slug) return null;

  let html = "";
  const detailsUrl = selected.detailsUrl ||
    `https://floxanimeindia.in.net/anime.php?slug=${encodeURIComponent(slug)}`;
  try {
    const detailsRes = await fetch(detailsUrl, {
      headers: { "User-Agent": "Mozilla/5.0", "Accept": "text/html,application/xhtml+xml" },
      signal: AbortSignal.timeout(5000)
    });
    if (detailsRes.ok) html = await detailsRes.text();
  } catch {}

  const epMatches = [...html.matchAll(/(?:watch\.php\?[^"'\\s]*?(?:anime|slug)=[^"'\\s&]+&ep=|\/episode\/)[^"'\\s]*?(\d+)(?:\/|["'&\s])/gi)]
    .map(m => Number(m[1])).filter(n => Number.isInteger(n) && n > 0);
  const explicitEpisodes = [...html.matchAll(/(?:episode|ep)[-_ ]?(?:number|no)?["'\s:=]+(\d+)/gi)]
    .map(m => Number(m[1])).filter(n => Number.isInteger(n) && n > 0);
  const episodeCount = Number(selected.episode_count || selected.episodes_count || selected.total_episodes || selected.episodes || 0);
  const epList = [...new Set([...epMatches, ...explicitEpisodes])].sort((a, b) => a - b);
  if (epList.length === 0 && episodeCount > 0 && episodeCount <= 300) {
    for (let n = 1; n <= episodeCount; n++) epList.push(n);
  }
  if (epList.length === 0) return null;

  return {
    found: true,
    slug,
    title: selected.title || selected.name || clean,
    mirror: "floxanimeindia.in.net",
    seasons: [1],
    totalEpisodes: epList.length,
    episodesBySeason: { 1: epList },
    catalogLanguage: "Hindi Dub"
  };
}

async function discoverWatchAniDub(query) {
  try {
    const clean = String(query || "").replace(/-/g, " ").trim();
    const searchUrl = `https://watchanidub.blogspot.com/feeds/posts/default?alt=json&q=${encodeURIComponent(clean)}&max-results=5`;
    const res = await fetch(searchUrl, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const data = await res.json();
    const entries = data.feed?.entry || [];
    for (const entry of entries) {
      const content = entry.content?.$t || "";
      const match = content.match(/<div class="ms-data"[^>]*>([\s\S]*?)<\/div>/i);
      if (!match) continue;
      const msData = JSON.parse(match[1]);
      const seasonsObj = msData.s || {};
      const seasons = Object.keys(seasonsObj).map(Number).sort((a, b) => a - b);
      if (seasons.length === 0) continue;
      let totalEpisodes = 0;
      const episodesBySeason = {};
      for (const s of seasons) {
        const epCount = (seasonsObj[String(s)] || []).length;
        episodesBySeason[s] = Array.from({ length: epCount }, (_, i) => i + 1);
        totalEpisodes += epCount;
      }
      return {
        found: true,
        slug: msData.id || query.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        title: entry.title?.$t || msData.id,
        mirror: "watchanidub.blogspot.com",
        seasons,
        totalEpisodes,
        episodesBySeason
      };
    }
  } catch {}
  return null;
}

async function discoverAnimeCenter(query) {
  try {
    const clean = String(query || "").replace(/-/g, " ").trim();
    const res = await fetch(`${ANIMECENTER_SUPABASE_URL}/rest/v1/series?title=ilike.*${encodeURIComponent(clean)}*&select=*&limit=1`, {
      headers: { "apikey": ANIMECENTER_ANON_KEY, "Authorization": `Bearer ${ANIMECENTER_ANON_KEY}` },
      signal: AbortSignal.timeout(4000)
    });
    if (!res.ok) return null;
    const items = await res.json();
    if (!items || items.length === 0) return null;
    const s = items[0];
    const slug = s.slug;

    const epRes = await fetch(`${ANIMECENTER_SUPABASE_URL}/rest/v1/episodes?series_slug=eq.${slug}&select=season_number,episode_number&order=season_number.asc,episode_number.asc`, {
      headers: { "apikey": ANIMECENTER_ANON_KEY, "Authorization": `Bearer ${ANIMECENTER_ANON_KEY}` },
      signal: AbortSignal.timeout(4000)
    });
    if (!epRes.ok) return null;
    const eps = await epRes.json();
    const seasonMap = {};
    for (const ep of eps) {
      const sNum = ep.season_number;
      const eNum = ep.episode_number;
      if (!seasonMap[sNum]) seasonMap[sNum] = new Set();
      seasonMap[sNum].add(eNum);
    }
    const seasons = Object.keys(seasonMap).map(Number).sort((a, b) => a - b);
    if (seasons.length === 0) return null;
    let totalEpisodes = 0;
    const episodesBySeason = {};
    for (const sn of seasons) {
      const epList = [...seasonMap[sn]].sort((a, b) => a - b);
      episodesBySeason[sn] = epList;
      totalEpisodes += epList.length;
    }
    return {
      found: true,
      slug,
      title: s.title,
      mirror: "animecenter.pages.dev",
      seasons,
      totalEpisodes,
      episodesBySeason
    };
  } catch {}
  return null;
}

const ANIMESALT_CATALOG_DOMAINS = [
  "animesalt.cx",
  "animesalttv.to",
  "animesalt.at",
  "animesalt.me"
];

function slugToCleanTitle(slug) {
  return String(slug || "")
    .replace(/-/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

/**
 * Check karta hai ki kisi anime slug par diye gaye domain me Abyss source hai ya nahi.
 * Sirf boolean return karta hai (koi URL store ya return nahi karta).
 */
async function verifyAnimeHasAbyssOnHost(host, slug, mediaType = "series") {
  const probeUrls = mediaType === "movie"
    ? [`https://${host}/movie/${slug}/`, `https://${host}/movies/${slug}/`]
    : [`https://${host}/episode/${slug}-1x1/`, `https://${host}/tv/${slug}-season-1/`, `https://${host}/tv/${slug}/`, `https://${host}/series/${slug}/`];
  for (const targetUrl of probeUrls) {
    try { const res = await fetch(getFetchUrl(targetUrl), { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(4500) });
      if (!res.ok) continue; const html = await res.text();
      if (/(?:abyss-multilang\.php|player\.php)\?data=[A-Za-z0-9+/=]+|\/player\/abyss\/[A-Za-z0-9_-]+|triggerEpisode\s*\(|abyssplayer\.com|abyss\.to|abysscdn/i.test(html)) return true;
    } catch {}
  }
  return false;
}

/**
 * Chaaro AnimeSalt domains check karke un sabhi anime ke clean names return karta hai
 * jinka Abyss source available hai. Output me koi URL nahi hota.
 */
async function discoverAllAbyssAnimeNames() {
  const cheerio = require("cheerio");
  const animeCandidates = new Map(); // slug -> { title, hosts: Set }

  // 1. Chaaro domains se anime catalog / sitemap / listing pages scan karna
  for (const host of ANIMESALT_CATALOG_DOMAINS) {
    const listingPaths = [
      "/series/",
      "/anime/",
      "/tv/",
      "/movies/",
      "/movie/",
      "/az-list/",
      "/"
    ];

    for (const p of listingPaths) {
      for (let page = 1; page <= 15; page++) {
        const pageUrl = page === 1
          ? `https://${host}${p}`
          : `https://${host}${p}page/${page}/`;

        try {
          const res = await fetch(getFetchUrl(pageUrl), {
            headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
            signal: AbortSignal.timeout(5000)
          });
          if (!res.ok) break;

          const html = await res.text();
          const $ = cheerio.load(html);
          let foundInPage = 0;

          $("a[href]").each((_, el) => {
            const href = String($(el).attr("href") || "");
            const match = href.match(/\/(series|anime|tv|movies?|film)\/([a-z0-9-]+)\/?$/i);
            if (!match) return;

            const mediaType = /^(?:movies?|film)$/i.test(match[1]) ? "movie" : "series";
            let slug = match[2].toLowerCase().replace(/-season-\d+$/, "");
            if (!slug || slug.length < 2 || /^(page|category|genre|tag)$/.test(slug)) return;

            const rawTitle = ($(el).attr("title") || $(el).text() || "").replace(/\s+/g, " ").trim();
            const cleanTitle = (rawTitle && rawTitle.length >= 2 && rawTitle.length <= 100 && !/^watch|download|episode/i.test(rawTitle))
              ? rawTitle
              : slugToCleanTitle(slug);

            if (!animeCandidates.has(slug)) {
              animeCandidates.set(slug, { title: cleanTitle, hosts: new Set(), mediaType });
            }
            animeCandidates.get(slug).hosts.add(host);
            foundInPage++;
          });

          // Agar is path par koi naya anime card nahi mila toh next page ruk jaye
          if (foundInPage === 0 || p === "/") break;
        } catch {
          break;
        }
      }
    }
  }

  // 2. Parallel verification: sirf wahi anime filter karein jinka Abyss source live hai
  const verifiedNames = new Set();
  const entries = [...animeCandidates.entries()];
  const BATCH_SIZE = 8;

  for (let i = 0; i < entries.length; i += BATCH_SIZE) {
    const batch = entries.slice(i, i + BATCH_SIZE);
    await Promise.allSettled(
      batch.map(async ([slug, info]) => {
        const hostsToCheck = [...info.hosts];
        for (const host of hostsToCheck) {
          const hasAbyss = await verifyAnimeHasAbyssOnHost(host, slug, info.mediaType);
          if (hasAbyss) {
            verifiedNames.add(info.title);
            break;
          }
        }
      })
    );
  }

  // Strictly sirf anime names ki sorted array return karna (zero URLs)
  return [...verifiedNames].sort((a, b) => a.localeCompare(b));
}


module.exports = {
  discoverAnimeSeries,
  discoverAnimeMovie,
  seriesMemoryCache,
  discoverWatchAniDub,
  discoverAnimeCenter,
  discoverFloxAnime,
  discoverAllAbyssAnimeNames,
  normalizeFloxTitle,
  pickFloxSearchResult,
  unwrapFloxSearchResults
};
