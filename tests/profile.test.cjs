const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

const context = vm.createContext({ URL });
for (const file of ["media.js", "profile-job.js"]) {
  vm.runInContext(readFileSync(`extension/${file}`, "utf8"), context);
}
const { profileName, listPosts, discoverPosts, postReport } = context.PhotoPocketProfileJob;
const instagram = "https://www.instagram.com";

test("only the profile grid route can start a whole-profile job", () => {
  assert.equal(profileName(`${instagram}/some.photographer/`), "some.photographer");
  for (const path of ["/p/AbC/", "/accounts/", "/explore/", "/someone/reels/", "/"]) {
    assert.equal(profileName(`${instagram}${path}`), null);
  }
});

test("discovery accepts already loaded grid links and deduplicates without scrolling", () => {
  const links = ["/p/A/?img_index=2", "/somebody/p/B/", "/p/B/", "/reel/Video/", "/other/p/Foreign/"];
  const result = listPosts(links, { base: `${instagram}/somebody/` });
  assert.deepEqual(Array.from(result, ({ code }) => code), ["A", "B"]);
  assert.equal(result[1].permalink, "/somebody/p/B/");
});

test("automatic discovery waits for another page and retains posts removed from the grid", async () => {
  let ticks = 0;
  const counts = [];
  const result = await discoverPosts({
    read: () => (ticks < 6 ? ["A", "B"] : ["B", "C"]).map((code) => ({ code, kind: "post" })),
    advance: () => ({ bottom: true, moved: false, loading: ticks < 8 }),
    wait: async () => { ticks++; },
    running: () => true,
    onCount: (count) => counts.push(count)
  });
  assert.deepEqual(Array.from(result.entries, ({ code }) => code), ["A", "B", "C"]);
  assert.deepEqual(counts, [2, 3]);
  assert.equal(result.reason, "end");
});

test("automatic discovery stops at the requested position before triggering another page", async () => {
  const result = await discoverPosts({
    read: () => [{ code: "A" }, { code: "B" }, { code: "C" }],
    advance: () => assert.fail("scrolls even though the range is already loaded"),
    wait: async () => {},
    running: () => true,
    limit: 2
  });
  assert.deepEqual(Array.from(result.entries, ({ code }) => code), ["A", "B"]);
  assert.equal(result.reason, "limit");
});

test("automatic discovery distinguishes a cancelled and a stalled load from the end", async () => {
  let ticks = 0;
  const job = {
    read: () => [{ code: "A" }],
    advance: () => ({ bottom: true, moved: false, loading: true }),
    wait: async () => { ticks++; }
  };
  const cancelled = await discoverPosts({ ...job, running: () => ticks < 2 });
  assert.equal(cancelled.reason, "cancelled");
  assert.equal(cancelled.entries.length, 1);
  const stalled = await discoverPosts({ ...job, running: () => true });
  assert.equal(stalled.reason, "stalled");
});

test("a complete carousel payload keeps slide order and metadata without navigating", () => {
  const data = { items: [{ index: 1, url: "a.jpg" }, { index: 2, url: "b.jpg" }], complete: true, date: "2025-07-04" };
  const result = postReport(data);
  assert.deepEqual(Array.from(result.photos, ({ index, url }) => [index, url]), [[1, "a.jpg"], [2, "b.jpg"]]);
  assert.equal(result.photos[0].date, "2025-07-04");
  assert.equal(result.incomplete, false);
});

test("previews are marked partial and videos do not become photo previews", () => {
  const preview = { url: "preview.jpg" };
  assert.equal(postReport(null, preview).preview, true);
  assert.equal(postReport(null, preview).incomplete, true);
  const result = postReport({ items: [], unavailableVideo: true }, preview);
  assert.equal(result.photos.length, 0);
  assert.equal(result.unavailableVideo, true);
});
