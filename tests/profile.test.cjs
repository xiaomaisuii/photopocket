const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

const context = vm.createContext({ URL });
for (const file of ["media.js", "profile-job.js"]) {
  vm.runInContext(readFileSync(`extension/${file}`, "utf8"), context);
}
const { profileName, listPosts, postReport } = context.PhotoPocketProfileJob;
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
