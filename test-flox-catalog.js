"use strict";
const assert = require("node:assert/strict");
const {
  normalizeFloxTitle,
  pickFloxSearchResult,
  unwrapFloxSearchResults
} = require("./anime-discovery");

assert.equal(normalizeFloxTitle("The Eminence in Shadow (Hindi Fan Dubbed)"), "the eminence in shadow");
assert.equal(normalizeFloxTitle("THE EMINENCE IN SHADOW"), "the eminence in shadow");

const results = [
  { title: "The Eminence in Shadow", slug: "the-eminence-in-shadow" },
  { title: "The Eminence in Shadow (Hindi Fan Dubbed)", slug: "the-eminence-in-shadow-hindi-fan-dubbed", audio: "Hindi" },
  { title: "Eminence", slug: "eminence" }
];
const picked = pickFloxSearchResult(results, "the eminence in shadow");
assert.equal(picked.slug, "the-eminence-in-shadow-hindi-fan-dubbed");
assert.deepEqual(unwrapFloxSearchResults({ data: results }), results);
assert.deepEqual(unwrapFloxSearchResults({ results }), results);
assert.deepEqual(unwrapFloxSearchResults(null), []);
console.log("Flox catalog matching tests passed.");
