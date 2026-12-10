const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");

const origin = "https://www.instagram.com";
const cdn = "https://scontent.example.cdninstagram.com";
const post = (code) => ({ code, kind: "post" });

function fixture(fetch, { realCooldown = false } = {}) {
  const persisted = {};
  const source = { key: "profile:artist", kind: "profile", owner: "artist" };
  const owner = { tabId: 1, documentId: "profile", nonce: "test" };
  const saved = [];
  const reports = [];
  const waiters = [];
  let state;
  let context;
  const chrome = {
    storage: { local: {
      get: async (keys) => structuredClone(Object.fromEntries(keys.map((key) => [key, persisted[key]]))),
      set: async (values) => Object.assign(persisted, structuredClone(values))
    }},
    runtime: {
      sendMessage: (message) => {
        if (message.action === "record") reports.push(message.report.code);
        return context.PhotoPocketJobStore.handle(message, owner, source, async (items) => {
          saved.push(...items.map(({ url }) => url));
          return { saved: items.map(() => true) };
        });
      }
    }
  };
  context = vm.createContext({
    chrome, URL, AbortController, AbortSignal, fetch,
    crypto: { randomUUID: () => owner.nonce }, location: { href: origin + "/artist/" },
    setTimeout: (callback, duration) => setTimeout(callback,
      realCooldown && duration > 650 && duration <= 1000 ? duration : duration < 1300 ? 0 : 20),
    clearTimeout,
    document: {
      createElement: () => ({
        content: {},
        set innerHTML(body) { this.content.querySelectorAll = () => [{ textContent: body }]; }
      })
    }
  });
  for (const file of ["media.js", "profile-job.js", "job-state.js", "job-store.js", "media-sources.js", "batch-runner.js"]) {
    vm.runInContext(readFileSync(`extension/${file}`, "utf8"), context);
  }
  const sources = context.PhotoPocketMediaSources;
  const controller = context.PhotoPocketBatch.createController({
    key: source.key,
    onState(next) {
      state = next;
      waiters.forEach((notify) => notify());
    },
    async readEntry(entry, signal) {
      const data = await sources.readBatchPostData(entry, origin, { signal, allowEmbed: true, photosOnly: true });
      return context.PhotoPocketProfileJob.postReport(data);
    }
  });
  function until(predicate) {
    return new Promise((resolve, reject) => {
      function check() {
        if (predicate(state)) {
          clearTimeout(timer);
          waiters.splice(waiters.indexOf(check), 1);
          resolve(state);
        }
      }
      const timer = setTimeout(() => reject(new Error(`Last batch state: ${JSON.stringify(state)}`)), 2500);
      waiters.push(check);
      check();
    });
  }
  return { controller, until, saved, reports };
}

function response(url, status, body = "", retryAfter) {
  return { url, status, ok: status >= 200 && status < 300, text: async () => body,
    headers: new Headers(retryAfter ? { "Retry-After": retryAfter } : {}) };
}

function photoData(code) {
  return JSON.stringify({ code, display_url: `${cdn}/${code}.jpg`, media_type: 1 });
}

test("batch continues after three unreadable posts and retry saves only previously missing media", async (t) => {
  let recovered = false;
  const batch = fixture(async (url) => {
    const [, , code] = new URL(url).pathname.split("/");
    return code === "D" || recovered ? response(url, 200, photoData(code)) : response(url, 404);
  });
  t.after(() => batch.controller.dispose());
  await batch.controller.start(["A", "B", "C", "D"].map(post), { media: "photo" });
  const state = await batch.until((view) => ["paused", "complete"].includes(view?.status));
  assert.equal(state.status, "complete");
  assert.equal(state.cursor, 4);
  assert.equal(state.failures, 3);
  assert.deepEqual(batch.saved, [`${cdn}/D.jpg`]);

  recovered = true;
  await batch.controller.retry();
  const done = await batch.until((view) => view?.status === "complete" && view.totals.saved === 4);
  assert.equal(done.failures, 0);
  assert.deepEqual(batch.reports, ["A", "B", "C", "D", "A", "B", "C"]);
});

test("a temporary webpage failure is retried once before recording the post", async (t) => {
  let requests = 0;
  const batch = fixture(async (url) => {
    if (url.endsWith("/embed/")) return response(url, 404);
    requests++;
    return requests === 1 ? response(url, 503) : response(url, 200, photoData("A"));
  });
  t.after(() => batch.controller.dispose());
  await batch.controller.start([post("A")], { media: "photo" });
  const done = await batch.until((view) => view?.status === "complete");
  assert.equal(requests, 2);
  assert.equal(done.failures, 0);
  assert.deepEqual(batch.saved, [`${cdn}/A.jpg`]);
  assert.deepEqual(batch.reports, ["A"]);
});

test("Instagram 429 honors Retry-After and automatically resumes at the same post", async (t) => {
  const requests = [];
  const batch = fixture(async (url) => {
    requests.push({ url, time: Date.now() });
    const [, , code] = new URL(url).pathname.split("/");
    return requests.length === 1 ? response(url, 429, "", "1") : response(url, 200, photoData(code));
  }, { realCooldown: true });
  t.after(() => batch.controller.dispose());
  await batch.controller.start([post("A"), post("B")], { media: "photo" });
  const first = await batch.until((view) => view?.cooldownUntil > Date.now() || view?.status === "paused");
  assert.equal(first.status, "running");
  assert.equal(first.cursor, 0);
  assert.match(first.detail, /429/);
  assert.equal(requests.length, 1);
  const done = await batch.until((view) => view?.status === "complete");
  assert.equal(done.totals.saved, 2);
  assert.deepEqual(batch.reports, ["A", "B"]);
  assert.equal(requests[1].url, requests[0].url);
  assert.ok(requests[1].time >= first.cooldownUntil);
});

test("cancelling a batch during cooldown prevents automatic resumption", async (t) => {
  let calls = 0;
  const batch = fixture(async (url) => {
    calls++;
    return response(url, 429, "", "1");
  }, { realCooldown: true });
  t.after(() => batch.controller.dispose());
  await batch.controller.start([post("A")], { media: "photo" });
  await batch.until((view) => view?.cooldownUntil > Date.now() || view?.status === "paused");
  const cancelled = await batch.controller.cancel();
  assert.equal(cancelled.status, "cancelled");
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(calls, 1);
  assert.deepEqual(batch.reports, []);
});

test("photo-only batches skip a known video with no downloadable URL", async (t) => {
  const batch = fixture(async (url) => response(url, 200, JSON.stringify({ code: "Video", media_type: 2 })));
  t.after(() => batch.controller.dispose());
  await batch.controller.start([post("Video")], { media: "photo", from: "2026-01-01" });
  const done = await batch.until((view) => view?.status === "complete");
  assert.equal(done.totals.skipped, 1);
  assert.equal(done.failures, 0);
  assert.deepEqual(batch.saved, []);
});

test("an unreadable post can recover from the matching public photo embed", async (t) => {
  const requests = [];
  const batch = fixture(async (url) => {
    requests.push(url);
    if (!url.endsWith("/embed/")) return response(url, 404);
    const context = { context: { shortcode: "A", type: "GraphImage" }, gql_data: {
      shortcode_media: { shortcode: "A", display_url: `${cdn}/A.jpg` }
    }};
    return response(url, 200, `load({"contextJSON":${JSON.stringify(JSON.stringify(context))}});`);
  });
  t.after(() => batch.controller.dispose());
  await batch.controller.start([post("A")], { media: "photo" });
  const done = await batch.until((view) => view?.status === "complete");
  assert.deepEqual(requests, [origin + "/p/A/", origin + "/p/A/embed/"]);
  assert.deepEqual(batch.saved, [`${cdn}/A.jpg`]);
  assert.equal(done.failures, 0);
});
