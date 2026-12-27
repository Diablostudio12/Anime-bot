"use strict";
const assert = require("node:assert/strict");
const { isImageAssetUrl, normalizeLanguage, getServerLabel, normalizeEpisodeLink, formatEpisodeBlock, formatSeasonOutput } = require("./episode-multilanguage");
const { explicitAbyssLanguage } = require("./mirror-manager");

const defaults = [
  { playerUrl: "https://ravok.buzz/video/sample", linkType: "DEFAULT", sourceMirror: "animecenter.pages.dev" },
  { playerUrl: "https://cybervynx.com/e/sample", linkType: "DEFAULT", sourceMirror: "animecenter.pages.dev" }
];
const tracks = ["Hindi", "Tamil", "Malayalam", "English", "Japanese"].map((language, i) => ({
  playerUrl: "https://player.abyssplayer.com/sample-" + i, language, linkType: "ABYSS", sourceMirror: "animesalt.at"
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
assert.equal(normalizeLanguage("Sub/Dub"), "Sub/Dub — Language unavailable");
assert.equal(normalizeLanguage("Track-3"), "Sub/Dub — Language unavailable");
assert.equal(normalizeLanguage("Server 6"), "Sub/Dub — Language unavailable");
assert.equal(normalizeLanguage("Server 7"), "Sub/Dub — Language unavailable");
assert.equal(normalizeLanguage("Hindi Dub"), "Hindi");
assert.equal(explicitAbyssLanguage('<div data-language="Tamil"><iframe src="https://player.abyssplayer.com/abc"></iframe></div>', "https://player.abyssplayer.com/abc"), "Tamil");
assert.equal(explicitAbyssLanguage('<iframe src="https://player.abyssplayer.com/abc"></iframe>', "https://player.abyssplayer.com/abc"), "");
const adjacentTracks = '<div data-language="Tamil"><iframe src="https://player.abyssplayer.com/tamil"></iframe></div>' +
  '<div data-language="English"><iframe src="https://player.abyssplayer.com/english"></iframe></div>' +
  '<div data-language="Japanese"><iframe src="https://player.abyssplayer.com/japanese"></iframe></div>' +
  '<div data-language="Telugu"><iframe src="https://player.abyssplayer.com/telugu"></iframe></div>';
assert.equal(explicitAbyssLanguage(adjacentTracks, "https://player.abyssplayer.com/english"), "English");
assert.equal(explicitAbyssLanguage(adjacentTracks, "https://player.abyssplayer.com/japanese"), "Japanese");
assert.equal(explicitAbyssLanguage(adjacentTracks, "https://player.abyssplayer.com/telugu"), "Telugu");
assert.equal(explicitAbyssLanguage(adjacentTracks, "https://player.abyssplayer.com/tamil"), "Tamil");
assert.equal(getServerLabel("player.nekomux.com"), "Nekomux");
assert.equal(getServerLabel("vidmoly.net"), "VidMoly");
assert.equal(getServerLabel("server6.example.com"), "Unknown Server");
assert.equal(normalizeEpisodeLink({ playerUrl: "https://filesforever.link/embed/abc", serverLabel: "Server 6" }).serverLabel, "FilesForever");
assert.equal(normalizeEpisodeLink({ playerUrl: "https://example.com/embed/abc", serverLabel: "Server 7" }).serverLabel, "Example");
const block = formatEpisodeBlock({ episode: 33, title: "The New Target", episodeUrl: "https://animesalt.cx/episode/test-2x33/", links });
assert.ok(block.includes("Episode 33 | The New Target"));
assert.equal((block.match(/Server • /g) || []).length, 2);
assert.ok(block.includes("Server • Ravok • Source: animecenter.pages.dev: https://ravok.buzz/video/sample"));
assert.ok(!block.includes("image.tmdb.org"));
assert.ok(!block.includes("cover.webp"));
assert.equal((block.match(/Abyss \(Multi-Lang\) •/g) || []).length, 5);
assert.ok(block.includes("Abyss Player"));
const duplicateBlock = formatEpisodeBlock({ episode: 1, title: "Test", links: [
  { playerUrl: "https://ravok.buzz/video/one", linkType: "DEFAULT" },
  { playerUrl: "https://ravok.buzz/video/one", linkType: "DEFAULT" }
] });
assert.equal((duplicateBlock.match(/Server •/g) || []).length, 1);
const output = formatSeasonOutput({ anime: "Naruto Shippuden", season: 2, episodes: [{ episode: 33, title: "The New Target", episodeUrl: "https://animesalt.cx/episode/test-2x33/", links }] });
assert.ok(output.includes("Naruto Shippuden - Season 2"));
console.log("Multilanguage output tests passed.");
