"use strict";

function normalizeLanguage(value) {
  const raw = String(value || "").trim();
  if (!raw) return "Unknown";
  const key = raw.toLowerCase().replace(/[-_]/g, " ").replace(/\s+/g, " ");
  const aliases = {
    hindi: "Hindi", "hindi dub": "Hindi", "hindi dubbed": "Hindi",
    tamil: "Tamil", "tamil dub": "Tamil",
    malayalam: "Malayalam", "malayalam dub": "Malayalam",
    telugu: "Telugu", "kannada": "Kannada",
    english: "English", "english dub": "English",
    japanese: "Japanese", "japanese sub": "Japanese",
    bangla: "Bangla", bengali: "Bangla"
  };
  return aliases[key] || raw;
}

function isImageAssetUrl(value) {
  const raw = String(value || "").trim();
  if (!raw || /^data:image\\//i.test(raw)) return true;
  let parsed;
  try { parsed = new URL(raw); } catch { return true; }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();
  if (/\\.(?:avif|bmp|gif|jpe?g|png|svg|webp|ico|tif{1,2})$/i.test(path)) return true;
  if (/(?:^|[./-])(image|images|img|poster|thumbnail|thumbs|covers|backdrop|avatars?)(?:[./-]|$)/i.test(host)) return true;
  if (/(?:^|\\/)(?:poster|thumbnail|thumb|cover|backdrop|logo|avatar|banner|still)(?:\\/|$)/i.test(path)) return true;
  if (/(?:^|[?&])(?:format|fm)=(?:avif|bmp|gif|jpe?g|png|svg|webp)(?:&|$)/i.test(parsed.search)) return true;
  return false;
}

function normalizeEpisodeLink(item) {
  const url = String(item && (item.playerUrl || item.link) || "").trim();
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || isImageAssetUrl(parsed.href)) return null;
  const linkType = String(item && item.linkType || (item && item.isAbyss ? "ABYSS" : "DEFAULT")).toUpperCase();
  const isAbyss = linkType === "ABYSS" || /abyssplayer\\.com|abyss\\.to|abysscdn/i.test(url);
  return {
    playerUrl: parsed.href,
    language: isAbyss ? normalizeLanguage(item.language) : "Default",
    linkType: isAbyss ? "ABYSS" : "DEFAULT",
    sourceMirror: String(item && (item.sourceMirror || item.mirror) || "").trim(),
    serverLabel: String(item && (item.serverLabel || item.sourceMirror || item.mirror) || "").trim()
  };
}

function formatEpisodeBlock({ episode, title, episodeUrl, links = [] }) {
  const safeLinks = links.map(normalizeEpisodeLink).filter(Boolean);
  const defaults = safeLinks.filter(x => x.linkType === "DEFAULT");
  const abyss = safeLinks.filter(x => x.linkType === "ABYSS");
  const lines = ["Episode " + episode + " | " + String(title || "Untitled").trim()];
  if (episodeUrl) lines.push("Episode URL: " + episodeUrl);
  for (const link of defaults) lines.push("Server • " + (link.serverLabel || "Default") + ": " + link.playerUrl);
  for (const link of abyss) lines.push("Abyss (Multi-Lang) • " + link.language + (link.serverLabel ? " • " + link.serverLabel : "") + ": " + link.playerUrl);
  return lines.join("\n");
}

function formatSeasonOutput({ anime, season, episodes = [] }) {
  const header = anime + " - Season " + season + " • " + episodes.length + " episodes";
  return [header, "=".repeat(Math.min(72, Math.max(24, header.length))), ...episodes.map(formatEpisodeBlock)]
    .join("\n\n");
}

module.exports = { normalizeLanguage, isImageAssetUrl, normalizeEpisodeLink, formatEpisodeBlock, formatSeasonOutput };
