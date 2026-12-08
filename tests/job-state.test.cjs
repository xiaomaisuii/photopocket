const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");
const context = vm.createContext({ URL });
for (const file of ["media.js", "profile-job.js", "job-state.js"]) {
  vm.runInContext(readFileSync(`extension/${file}`, "utf8"), context);
}
const { batchSource, entriesFrom, normalizeOptions, dateMatch, batchSnapshot } = context.PhotoPocketJob;

test("identifies a profile, a saved collection and only the supported Instagram sources", () => {
  assert.equal(batchSource("https://www.instagram.com/photographer/").key, "profile:photographer");
  assert.equal(batchSource("https://www.instagram.com/photographer/saved/123/").key, "saved:photographer:123");
  assert.equal(batchSource("https://www.instagram.com/photographer/reels/").key, "profile:photographer:reels");
  assert.equal(batchSource("https://foreign.test/photographer/"), null);
});

test("deduplicates equivalent post routes and applies the original profile range", () => {
  const raw = [{ code: "A", kind: "post" }, { code: "B", kind: "reel" }, { code: "A", kind: "post" }, { code: "C", kind: "post" }];
  const entries = entriesFrom(raw, normalizeOptions({ first: 2, last: 3 }));
  assert.deepEqual(Array.from(entries, (entry) => entry.code), ["B", "C"]);
});

test("date range is inclusive and does not silently include posts with unknown dates", () => {
  const options = normalizeOptions({ from: "2026-01-01", to: "2026-02-28" });
  assert.equal(dateMatch("2026-01-01", options), "match");
  assert.equal(dateMatch("2026-03-01", options), "skip");
  assert.equal(dateMatch("", options), "unknown");
});

test("snapshot separates confirmed saves, pending browser downloads, failed assets and skipped entries", () => {
  const view = batchSnapshot({
    status: "paused", cursor: 2, total: 5, saved: 4, skipped: 2, options: {},
    records: {
      "post:A": { pending: [{ id: 11 }, { id: 12 }], failed: 0 },
      "post:B": { pending: [], failed: 2, incomplete: true }
    }
  });
  assert.deepEqual({ ...view.totals }, { saved: 4, queued: 2, failed: 2, skipped: 2 });
  assert.equal(view.failures, 1);
});
