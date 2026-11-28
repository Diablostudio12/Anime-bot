"use strict";
const assert = require("node:assert/strict");
const { normalizeEpisodeLink, formatEpisodeBlock, formatSeasonOutput } = require("./episode-multilanguage");

const defaults = [
  { playerUrl: "https://ravok.buzz/video/sample", linkType: "DEFAULT" },
  { playerUrl: "https://cybervynx.com/e/sample", linkType: "DEFAULT" }
];
const tracks = ["Hindi", "Tamil", "Malayalam", "English", "Japanese"].map((language, i) => ({
  playerUrl: \`https://player.abyssplayer.com/sample-\${i}\`, language, linkType: "ABYSS"
}));
const links = [...defaults, ...tracks];
assert.equal(normalizeEpisodeLink({ playerUrl: "javascript:alert(1)", language: "Hindi" }), null);
assert.equal(normalizeEpisodeLink({ playerUrl: "https://example.com/embed", linkType: "DEFAULT" }).language, "Default");
const block = formatEpisodeBlock({ episode: 33, title: "The New Target", episodeUrl: "https://animesalt.cx/episode/test-2x33/", links });
assert.ok(block.includes("Episode 33 | The New Target"));
assert.equal((block.match(/Server • Default:/g) || []).length, 2);
assert.equal((block.match(/Abyss \(Multi-Lang\) •/g) || []).length, 5);
const output = formatSeasonOutput({ anime: "Naruto Shippuden", season: 2, episodes: [{ episode: 33, title: "The New Target", episodeUrl: "https://animesalt.cx/episode/test-2x33/", links }] });
assert.ok(output.includes("Naruto Shippuden - Season 2"));
console.log("Multilanguage output tests passed.");
