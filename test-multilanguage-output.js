"use strict";
const assert = require("node:assert/strict");
const { isImageAssetUrl, normalizeLanguage, normalizeEpisodeLink, formatEpisodeBlock, formatSeasonOutput } = require("./episode-multilanguage");
const { explicitAbyssLanguage } = require("./mirror-manager");

assert.equal(isImageAssetUrl("https://image.tmdb.org/t/p/w500/poster.jpg"), true);
assert.equal(isImageAssetUrl("https://cdn.example.com/posters/cover.webp"), true);
assert.equal(isImageAssetUrl("https://player.abyssplayer.com/episode/abc"), false);
assert.equal(normalizeLanguage("Hindi Dub"), "Hindi");
assert.equal(normalizeEpisodeLink({ playerUrl: "javascript:alert(1)", language: "Hindi" }), null);
assert.equal(normalizeEpisodeLink({ playerUrl: "https://ravok.buzz/video/sample", language: "Hindi" }), null);
assert.equal(normalizeEpisodeLink({ playerUrl: "https://player.abyssplayer.com/sample", language: "Tamil" }), null);
assert.equal(normalizeEpisodeLink({ playerUrl: "https://player.abyssplayer.com/sample", language: "Unknown Track 1" }), null);
assert.equal(normalizeEpisodeLink({ playerUrl: "https://player.abyssplayer.com/sample", language: "Hindi Dub" }).language, "Hindi");
assert.equal(normalizeEpisodeLink({ playerUrl: "https://player.abyssplayer.com/sample", language: "Hindi Dub" }).serverLabel, "Abyss Player");

assert.equal(explicitAbyssLanguage('<div data-language="Tamil"><iframe src="https://player.abyssplayer.com/abc"></iframe></div>', "https://player.abyssplayer.com/abc"), "Tamil");
assert.equal(explicitAbyssLanguage('<iframe src="https://player.abyssplayer.com/abc"></iframe>', "https://player.abyssplayer.com/abc"), "");
const adjacentTracks = '<div data-language="Tamil"><iframe src="https://player.abyssplayer.com/tamil"></iframe></div>' +
  '<div data-language="Hindi"><iframe src="https://player.abyssplayer.com/hindi"></iframe></div>' +
  '<div data-language="English"><iframe src="https://player.abyssplayer.com/english"></iframe></div>';
assert.equal(explicitAbyssLanguage(adjacentTracks, "https://player.abyssplayer.com/hindi"), "Hindi");
assert.equal(explicitAbyssLanguage(adjacentTracks, "https://player.abyssplayer.com/english"), "English");

const links = [
  { playerUrl: "https://player.abyssplayer.com/hindi-1", language: "Hindi", linkType: "ABYSS", sourceMirror: "animesalt.cx" },
  { playerUrl: "https://player.abyssplayer.com/tamil-1", language: "Tamil", linkType: "ABYSS", sourceMirror: "animesalt.cx" },
  { playerUrl: "https://player.abyssplayer.com/english-1", language: "English", linkType: "ABYSS", sourceMirror: "animesalt.cx" },
  { playerUrl: "https://ravok.buzz/video/sample", language: "Hindi", linkType: "DEFAULT" },
  { playerUrl: "https://image.tmdb.org/t/p/w500/poster.jpg", language: "Hindi" }
];
const block = formatEpisodeBlock({ episode: 33, title: "The New Target", episodeUrl: "https://animesalt.cx/episode/test-2x33/", links });
assert.ok(block.includes("Episode 33 | The New Target"));
assert.ok(block.includes("Abyss Player • Hindi"));
assert.ok(block.includes("https://player.abyssplayer.com/hindi-1"));
assert.ok(!block.includes("tamil-1"));
assert.ok(!block.includes("english-1"));
assert.ok(!block.includes("ravok.buzz"));
assert.ok(!block.includes("image.tmdb.org"));
assert.equal((block.match(/Abyss Player • Hindi •/g) || []).length, 1);

const output = formatSeasonOutput({ anime: "Naruto Shippuden", season: 2, episodes: [
  { episode: 33, title: "The New Target", episodeUrl: "https://animesalt.cx/episode/test-2x33/", links }
] });
assert.ok(output.includes("Naruto Shippuden - Season 2"));
assert.ok(output.includes("Abyss Player • Hindi"));
assert.ok(!output.includes("Tamil"));
assert.ok(!output.includes("English"));
console.log("Hindi Abyss-only output tests passed.");
