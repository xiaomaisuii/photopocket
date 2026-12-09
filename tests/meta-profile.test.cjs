const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

const context = vm.createContext({ URL, AbortSignal });
for (const file of ["media.js", "profile-job.js", "job-state.js", "meta-profile.js"]) {
  vm.runInContext(readFileSync(`extension/${file}`, "utf8"), context);
}
const meta = context.PhotoPocketMetaProfile;
const { entriesFrom, dateMatch, publicationDate } = context.PhotoPocketJob;
const image = "https://scontent.example.cdninstagram.com/photo.jpg";
const clip = "https://scontent.example.cdninstagram.com/video.mp4";
const single = (code, time = "2026-04-01T16:30:00+0000") => ({
  permalink: `https://www.instagram.com/p/${code}/`, media_type: "IMAGE", media_url: image, timestamp: time
});

test("official request reconstructs only the fixed Graph origin from a validated cursor", () => {
  const url = meta.requestUrl("123456789", "photo.artist", "abc_-+=/");
  assert.equal(url.origin, "https://graph.facebook.com");
  assert.match(url.searchParams.get("fields"), /business_discovery\.username\(photo\.artist\).*media\.limit\(50\)\.after\(abc_-\+=\/\)/);
  for (const [id, name, cursor] of [["1/2", "valid", ""], ["123", "a){id}", ""], ["123", "valid", "https://example.com"]]) {
    assert.throws(() => meta.requestUrl(id, name, cursor));
  }
});

test("keeps carousel positions and reports media withheld by Meta", () => {
  const data = { business_discovery: { media_count: 2, media: { data: [
    single("A"),
    { permalink: "https://www.instagram.com/p/B/", media_type: "CAROUSEL_ALBUM", timestamp: "2026-04-02T10:00:00+0800",
      children: { data: [{ id: "12", media_type: "IMAGE", media_url: image },
        { id: "13", media_type: "VIDEO" }, { id: "14", media_type: "VIDEO", media_url: clip }] } }
  ], paging: { cursors: { after: "next1" } } } } };
  const page = meta.parsePage(data, 200, "artist");
  assert.equal(page.cursor, "next1");
  const [a, b] = page.posts;
  assert.equal(a.entry.provider, "meta");
  assert.equal(b.data.items.map(({ index }) => index).join(","), "1,3");
  assert.equal(b.data.items[1].mediaId, "14");
  assert.equal(b.data.unavailableVideo, true);
  assert.equal(b.data.complete, true);
  assert.equal(b.data.author, "artist");
  assert.equal(b.data.date, "2026-04-02");
  assert.equal(entriesFrom([a.entry], { first: 1 })[0].provider, "meta");
});

test("only explicit discovery unavailability triggers website fallback", () => {
  assert.equal(meta.parsePage({ business_discovery: null }, 200, "artist").status, "unsupported");
  assert.equal(meta.parsePage({ error: { code: 100, message: "Cannot find User" } }, 400, "artist").status, "unsupported");
  for (const code of [10, 100, 190, 200, 80002]) {
    const response = meta.parsePage({ error: { code, message: "private token detail" } }, 400, "artist");
    assert.equal(response.status, "error");
    assert.doesNotMatch(response.error, /private token detail/);
  }
  assert.equal(meta.parsePage({ business_discovery: null }, 200, "artist", "next").status, "error");
  assert.equal(meta.parsePage({}, 200, "artist").status, "error");
});

test("pagination deduplicates posts, stops at the requested position, and marks an incomplete scan", async () => {
  const responses = {
    "": { status: "ok", total: 3, cursor: "next1", posts: [{ entry: { code: "A" } }, { entry: { code: "B" } }] },
    next1: { status: "ok", total: 3, cursor: "next2", posts: [{ entry: { code: "B" } }, { entry: { code: "C" } }] },
    next2: { status: "ok", total: 3, cursor: "", posts: [] }
  };
  const requested = [];
  const readPage = async (cursor) => { requested.push(cursor); return responses[cursor]; };
  const result = await meta.collect({ readPage, limit: 3 });
  assert.deepEqual(Array.from(result.posts.keys()), ["A", "B", "C"]);
  assert.deepEqual(requested, ["", "next1"]);
  responses.next1.cursor = "";
  responses.next1.total = 4;
  assert.equal((await meta.collect({ readPage })).reason, "incomplete");
  responses.next1.cursor = "next1";
  assert.equal((await meta.collect({ readPage })).reason, "incomplete");
  let active = true;
  assert.equal((await meta.collect({ running: () => active, readPage: async () => {
    active = false;
    return responses[""];
  } })).reason, "cancelled");
});

test("publication range includes both boundaries in the browser's local calendar", () => {
  const from = "2026-04-02";
  const to = "2026-04-03";
  const date = (value) => publicationDate({ time: value }, "Asia/Shanghai");
  assert.equal(dateMatch(date("2026-04-01T15:59:59Z"), { from, to }), "skip");
  assert.equal(dateMatch(date("2026-04-01T16:00:00Z"), { from, to }), "match");
  assert.equal(dateMatch(date("2026-04-03T15:59:59Z"), { from, to }), "match");
  assert.equal(dateMatch(date("2026-04-03T16:00:00Z"), { from, to }), "skip");
  assert.equal(dateMatch(publicationDate({}), { from, to }), "unknown");
  assert.equal(publicationDate({ date: from }), from);
});
