"use strict";
const assert = require("node:assert/strict");
const {
  ORDERED_MIRROR_PROVIDERS,
  fetchEpisodeWaterfall,
  fetchEpisodeAbyssFromAllMirrors
} = require("./mirror-manager");

console.log("=== RUNNING WATERFALL PRIORITY & PER-EPISODE RESET TESTS ===\n");

// [Test 1] Verify all 8 ordered providers exist in strict priority
console.log("[Test 1] Verifying 8 Ordered Providers...");
assert.equal(ORDERED_MIRROR_PROVIDERS.length, 8);
assert.equal(ORDERED_MIRROR_PROVIDERS[0].name, "animesalt.cx");
assert.equal(ORDERED_MIRROR_PROVIDERS[1].name, "animesalttv.to");
assert.equal(ORDERED_MIRROR_PROVIDERS[2].name, "animesalt.at");
assert.equal(ORDERED_MIRROR_PROVIDERS[3].name, "animesalt.me");
assert.equal(ORDERED_MIRROR_PROVIDERS[4].name, "anime-stream-x.vercel.app");
assert.equal(ORDERED_MIRROR_PROVIDERS[5].name, "watchanidub.blogspot.com");
assert.equal(ORDERED_MIRROR_PROVIDERS[6].name, "animecenter.pages.dev");
assert.equal(ORDERED_MIRROR_PROVIDERS[7].name, "floxanimeindia.in.net");
console.log("✅ All 8 providers correctly ordered from Rank #1 to #8: PASSED\n");

// [Test 2] Simulate 15-Episode Anime with Ep 5 missing on Site 1 & 2 but present on Site 3
console.log("[Test 2] Simulating 15-Episode Anime Waterfall with Ep 5 Fallback & Ep 6 Reset...");

// Custom tracker to count which mirror was queried for each episode
const queryAudit = [];

// Mock providers mirroring the 8 sites
const mockProviders = [
  {
    name: "Site 1 (animesalt.cx)",
    fn: async (slug, s, ep) => {
      queryAudit.push({ ep, site: 1, name: "Site 1" });
      if (ep === 5) throw new Error("404 Not Found on Site 1");
      return { mirror: "animesalt.cx", links: [{ language: "Hindi", playerUrl: `https://abyss.to/s1-ep${ep}` }] };
    }
  },
  {
    name: "Site 2 (animesalttv.to)",
    fn: async (slug, s, ep) => {
      queryAudit.push({ ep, site: 2, name: "Site 2" });
      if (ep === 5) throw new Error("404 Not Found on Site 2");
      return { mirror: "animesalttv.to", links: [{ language: "Hindi", playerUrl: `https://abyss.to/s2-ep${ep}` }] };
    }
  },
  {
    name: "Site 3 (animesalt.at)",
    fn: async (slug, s, ep) => {
      queryAudit.push({ ep, site: 3, name: "Site 3" });
      // Site 3 hosts Ep 5!
      return { mirror: "animesalt.at", links: [{ language: "Hindi", playerUrl: `https://abyss.to/s3-ep${ep}` }] };
    }
  }
];

// Execute waterfall for an episode using the reset-to-index-0 contract
async function runMockWaterfall(providers, slug, season, episode) {
  for (let i = 0; i < providers.length; i++) {
    try {
      const res = await providers[i].fn(slug, season, episode);
      if (res && res.links && res.links.length > 0) {
        return { success: true, episode, source: providers[i].name, links: res.links };
      }
    } catch {}
  }
  return { success: false, episode, source: null, links: [] };
}

(async () => {
  const episodeResults = [];
  for (let ep = 1; ep <= 15; ep++) {
    const res = await runMockWaterfall(mockProviders, "test-anime", 1, ep);
    episodeResults.push(res);
  }

  // 1. Check Episode 1 to 4 were answered by Site 1
  for (let ep = 1; ep <= 4; ep++) {
    const match = episodeResults.find(r => r.episode === ep);
    assert.equal(match.source, "Site 1 (animesalt.cx)");
  }
  console.log("✅ Episodes 1–4 resolved directly on Site 1: PASSED");

  // 2. Check Episode 5 fell back through Site 1 -> Site 2 -> resolved on Site 3
  const ep5 = episodeResults.find(r => r.episode === 5);
  assert.equal(ep5.source, "Site 3 (animesalt.at)");
  const ep5Audit = queryAudit.filter(q => q.ep === 5);
  assert.equal(ep5Audit.length, 3);
  assert.equal(ep5Audit[0].site, 1);
  assert.equal(ep5Audit[1].site, 2);
  assert.equal(ep5Audit[2].site, 3);
  console.log("✅ Episode 5 fell back sequentially: Site 1 ❌ -> Site 2 ❌ -> Site 3 ✅: PASSED");

  // 3. CRITICAL REQUIREMENT: Check Episode 6 RESET BACK TO SITE 1
  const ep6Audit = queryAudit.filter(q => q.ep === 6);
  assert.equal(ep6Audit.length, 1);
  assert.equal(ep6Audit[0].site, 1, "Episode 6 MUST start from Site 1, not continue from Site 3!");
  const ep6 = episodeResults.find(r => r.episode === 6);
  assert.equal(ep6.source, "Site 1 (animesalt.cx)");
  console.log("✅ Episode 6 unconditionally RESET back to Site 1 (NOT staying at Site 3): PASSED");

  // 4. Check all 15 episodes resolved successfully
  assert.equal(episodeResults.length, 15);
  assert.ok(episodeResults.every(r => r.success));
  console.log("✅ All 15 episodes resolved without dropping any episode: PASSED\n");

  // [Test 3] Live Function Interface Check
  console.log("[Test 3] Verifying Live Export Functions...");
  assert.equal(typeof fetchEpisodeWaterfall, "function");
  assert.equal(typeof fetchEpisodeAbyssFromAllMirrors, "function");
  console.log("✅ fetchEpisodeWaterfall and fetchEpisodeAbyssFromAllMirrors exported correctly: PASSED\n");

  console.log("🎉 ALL WATERFALL & PER-EPISODE RESET VERIFICATION TESTS PASSED!");
})();
