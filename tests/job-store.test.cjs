const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");

function fixture() {
  const persisted = {};
  const downloads = new Map();
  const chrome = {
    storage: { local: {
      get: async (keys) => structuredClone(Object.fromEntries(keys.map((key) => [key, persisted[key]]))),
      set: async (values) => Object.assign(persisted, structuredClone(values))
    }},
    tabs: { get: async (id) => ({ id }) },
    downloads: { search: async ({ id }) => downloads.has(id) ? [{ id, state: downloads.get(id) }] : [] }
  };
  const context = vm.createContext({ URL, chrome });
  for (const file of ["media.js", "profile-job.js", "job-state.js", "job-store.js"]) {
    vm.runInContext(readFileSync(`extension/${file}`, "utf8"), context);
  }

  const source = { key: "links", kind: "links" };
  const owner = { tabId: 1, documentId: "first", nonce: "one" };
  const other = { tabId: 2, documentId: "other", nonce: "two" };
  const saveCalls = [];
  let save = async (items) => {
    const ids = items.map((_, index) => 101 + index);
    ids.forEach((id) => downloads.set(id, "in_progress"));
    return { ids };
  };
  const handle = (action, params = {}, actor = owner) =>
    context.PhotoPocketJobStore.handle({ action, ...params }, actor, source, async (items, options) => {
      saveCalls.push({ items: items.map((item) => ({ ...item })), options: { ...options } });
      return save(items, options);
    });
  return { saveCalls, downloads, handle, owner, other, setSave: (handler) => { save = handler; } };
}

const post = (code) => ({ code, kind: "post" });
const photo = (code, name) => ({ code, url: `https://scontent.example.cdninstagram.com/${name}.jpg` });

test("lease prevents a competing tab and restores work after a page reload", async () => {
  const { handle, owner, other, downloads } = fixture();
  await handle("start", { entries: [post("A"), post("B")] });
  assert.equal((await handle("next")).entry.code, "A");
  assert.equal((await handle("start", { entries: [post("Unexpected")] }, other)).accepted, false);
  let state = (await handle("record", { report: { ...post("A"), photos: [photo("A", "a")] } })).view;
  assert.equal(state.totals.queued, 1);
  assert.equal(state.totals.saved, 0);
  downloads.set(101, "complete");

  const reloaded = { ...owner, documentId: "reloaded", nonce: "three" };
  state = (await handle("status", {}, reloaded)).view;
  assert.equal(state.status, "paused");
  assert.equal(state.totals.saved, 1);
  assert.equal((await handle("record", { report: { ...post("B"), photos: [] } })).accepted, false);
  assert.equal((await handle("claim", {}, reloaded)).accepted, true);
  assert.equal((await handle("next", {}, reloaded)).entry.code, "B");
});

test("a failed asset can be retried without resubmitting saved media in the same post", async () => {
  const { handle, saveCalls, setSave, downloads } = fixture();
  await handle("start", { entries: [post("A")] });
  const report = { ...post("A"), photos: [photo("A", "a"), photo("A", "b")] };
  await handle("record", { report });
  downloads.set(101, "complete");
  downloads.set(102, "interrupted");
  const first = (await handle("status")).view;
  assert.deepEqual({ ...first.totals }, { saved: 1, queued: 0, failed: 1, skipped: 0 });
  assert.equal(first.failures, 1);

  setSave(async () => ({ saved: [true] }));
  assert.equal((await handle("retry")).accepted, true);
  const retried = (await handle("record", { report })).view;
  assert.deepEqual(Array.from(saveCalls.at(-1).items, (item) => item.url.split("/").pop()), ["b.jpg"]);
  assert.equal(retried.totals.saved, 2);
  assert.equal(retried.failures, 0);
});

test("ZIP combines assets from more than one post into a single saving operation", async () => {
  const { handle, saveCalls } = fixture();
  await handle("start", { entries: [post("A"), post("B")], options: { format: "zip" } });
  await handle("record", { report: { ...post("A"), photos: [photo("A", "a")] } });
  assert.equal(saveCalls.length, 0);
  await handle("record", { report: { ...post("B"), photos: [photo("B", "b")] } });
  assert.equal(saveCalls.length, 1);
  assert.equal(saveCalls[0].options.format, "zip");
  assert.deepEqual(Array.from(saveCalls[0].items, (item) => item.code), ["A", "B"]);
});
