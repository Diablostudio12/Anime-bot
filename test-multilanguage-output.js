"use strict";
const assert = require("node:assert/strict");
const { isImageAssetUrl, normalizeEpisodeLink, formatEpisodeBlock, formatSeasonOutput } = require("./episode-multilanguage");

const defaults = [
  { playerUrl: "https://ravok.buzz/video/sample", linkType: "DEFAULT", serverLabel: "Ravok" },
  { playerUrl: "https://cybervynx.com/e/sample", linkType: "DEFAULT", serverLabel: "Cybervynx" }
];
const tracks = ["Hindi", "Tamil", "Malayalam", "English", "Japanese"].map((language, i) => ({
  playerUrl: "https://player.abyssplayer.com/sample-" + i, language, linkType: "ABYSS"
}));
const imageLinks = [
  { playerUrl: "https://image.tmdb.org/t/p/w500/poster.jpg", linkType: "DEFAULT" },
  { playerUrl: "https://cdn.example.com/posters/cover.webp", linkType: "ABYSS", language: "Hindi" }
];
const links = [...defaults, ...tracks, ...imageLinks];
assert.equal(isImageAssetUrl("https://image.tmdb.org/t/p/w500/poster.jpg"), true);
assert.equal(isImageAssetUrl("https://cdn.example.com/posters/cover.webp"), true);
assert.equal(isImageAssetUrl("https://ravok.buzz/video/sample"), false);
assert.equal(normalizeEpisodeLink({ playerUrl: "javascript:alert(1)", language: "Hindi" }), null);
assert.equal(normalizeEpisodeLink({ playerUrl: "https://example.com/embed", linkType: "DEFAULT" }).language, "Default");
const block = formatEpisodeBlock({ episode: 33, title: "The New Target", episodeUrl: "https://animesalt.cx/episode/test-2x33/", links });
assert.ok(block.includes("Episode 33 | The New Target"));
assert.equal((block.match(/Server • /g) || []).length, 2);
assert.ok(block.includes("Server • Ravok: https://ravok.buzz/video/sample"));
assert.ok(!block.includes("image.tmdb.org"));
assert.ok(!block.includes("cover.webp"));
assert.equal((block.match(/Abyss \(Multi-Lang\) •/g) || []).length, 5);
const output = formatSeasonOutput({ anime: "Naruto Shippuden", season: 2, episodes: [{ episode: 33, title: "The New Target", episodeUrl: "https://animesalt.cx/episode/test-2x33/", links }] });
assert.ok(output.includes("Naruto Shippuden - Season 2"));
console.log("Multilanguage output tests passed.");
