"use strict";

function normalizeLanguage(value) {
  const raw = String(value || "").trim();
  if (!raw || /^sub\s*\/\s*dub$/i.test(raw)) return "Sub/Dub — Language unavailable";
  // Track/server ordinals are placeholders, not language metadata.
  if (/^(?:track|server)\s*[-#]?\s*\d+$/i.test(raw)) {
    return "Sub/Dub — Language unavailable";
  }
  const key = raw.toLowerCase().replace(/[-_]/g, " ").replace(/\s+/g, " ");
  const aliases = {
    hindi: "Hindi", "hindi dub": "Hindi", "hindi dubbed": "Hindi",
    tamil: "Tamil", "tamil dub": "Tamil",
    malayalam: "Malayalam", "malayalam dub": "Malayalam",
    telugu: "Telugu", "telugu dub": "Telugu", kannada: "Kannada",
    english: "English", "english dub": "English",
    japanese: "Japanese", "japanese sub": "Japanese",
    bangla: "Bangla", bengali: "Bangla"
  };
  return aliases[key] || raw;
}

function isImageAssetUrl(value) {
  const raw = String(value || "").trim();
  if (!raw || /^data:image\//i.test(raw)) return true;
  let parsed;
  try { parsed = new URL(raw); } catch { return true; }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();
  if (/\.(?:avif|bmp|gif|jpe?g|png|svg|webp|ico|tif{1,2})$/i.test(path)) return true;
  if (/(?:^|[./-])(image|images|img|poster|thumbnail|thumbs|covers|backdrop|avatars?)(?:[./-]|$)/i.test(host)) return true;
  if (/(?:^|\/)(?:poster|thumbnail|thumb|cover|backdrop|logo|avatar|banner|still)(?:\/|$)/i.test(path)) return true;
  if (/(?:^|[?&])(?:format|fm)=(?:avif|bmp|gif|jpe?g|png|svg|webp)(?:&|$)/i.test(parsed.search)) return true;
  return false;
}

function getServerLabel(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^www\./, "");
  const known = {
    "player.nekomux.com": "Nekomux", "player.abyssplayer.com": "Abyss Player",
    "abyssplayer.com": "Abyss Player", "ravok.buzz": "Ravok",
    "rubystm.com": "RubySTM", "filesforever.link": "FilesForever",
    "vidc.upns.pro": "VIDC", "vidmoly.net": "VidMoly", "voe.sx": "Voe",
    "vidara.to": "Vidara", "filesunny-play.com": "FileSunny Play",
    "blakiteapi.xyz": "Blakite"
  };
  if (known[host]) return known[host];
  const parts = host.split(".");
  const candidate = parts[0] === "player" || parts[0] === "embed" ? parts[1] : parts[0];
  if (!candidate || /^server\d*$/i.test(candidate) || /^(?:unknown|default)$/i.test(candidate)) return "Unknown Server";
  return String(candidate || host).replace(/[-_]+/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}

function normalizeEpisodeLink(item) {
  const url = String(item && (item.playerUrl || item.link) || "").trim();
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || isImageAssetUrl(parsed.href)) return null;

  const host = parsed.hostname.toLowerCase();
  const isAbyss = host === "abyssplayer.com" || host.endsWith(".abyssplayer.com") ||
    host === "abyss.to" || host.endsWith(".abyss.to") ||
    host === "abysscdn" || host.endsWith(".abysscdn");
  if (!isAbyss) return null;

  const rawLanguage = String(item && item.language || "").trim().toLowerCase()
    .replace(/[-_]+/g, " ").replace(/\s+/g, " ");
  if (!/^(?:hi|hindi)(?:\b|\s|$)/i.test(rawLanguage) &&
      !/^hindi\s+(?:dub|dubbed|audio|track)\b/i.test(rawLanguage)) return null;

  return {
    playerUrl: parsed.href,
    language: "Hindi",
    linkType: "ABYSS",
    sourceMirror: String(item && (item.sourceMirror || item.mirror) || "").trim(),
    serverLabel: "Abyss Player"
  };
}

function formatEpisodeBlock({ episode, title, episodeUrl, links = [] }) {
  const safeLinks = [...new Map(links.map(normalizeEpisodeLink).filter(Boolean).map(link => [link.playerUrl, link])).values()];
  const abyss = safeLinks.filter(x => x.linkType === "ABYSS");
  const lines = ["Episode " + episode + " | " + String(title || "Untitled").trim()];
  if (episodeUrl) lines.push("Episode URL: " + episodeUrl);
  const sourceLabel = link => link.sourceMirror && link.sourceMirror.toLowerCase() !== link.serverLabel.toLowerCase()
    ? " • Source: " + link.sourceMirror : "";
  for (const link of abyss) lines.push("Abyss Player • " + link.language + " • " + (link.serverLabel || "Unknown Server") + sourceLabel(link) + ": " + link.playerUrl);
  return lines.join("\n");
}

function formatSeasonOutput({ anime, season, episodes = [] }) {
  const header = anime + " - Season " + season + " • " + episodes.length + " episodes";
  return [header, "=".repeat(Math.min(72, Math.max(24, header.length))), ...episodes.map(formatEpisodeBlock)].join("\n\n");
}

function formatMovieOutput({ title, movieUrl, links = [] }) {
  const unique = [...new Map(links.filter(item => item && /^https?:\/\//i.test(String(item.playerUrl || item.link || "")))
    .map(item => [String(item.playerUrl || item.link), item])).values()];
  const lines = ["Movie | " + String(title || "Untitled").trim()];
  if (movieUrl) lines.push("Movie URL: " + movieUrl);
  for (const item of unique) {
    const url = String(item.playerUrl || item.link);
    const language = normalizeLanguage(item.language);
    const server = item.serverLabel || getServerLabel((() => { try { return new URL(url).hostname; } catch { return ""; } })());
    lines.push((item.linkType === "ABYSS" ? "Abyss Player" : "Player / Embed") + " • " + language + " • " + server + ": " + url);
  }
  if (!unique.length) lines.push("No player/embed links were found on the movie page.");
  return lines.join("\n");
}

module.exports = { formatMovieOutput, normalizeLanguage, isImageAssetUrl, getServerLabel, normalizeEpisodeLink, formatEpisodeBlock, formatSeasonOutput };
