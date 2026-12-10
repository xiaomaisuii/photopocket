const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");

const context = vm.createContext({ URL });
for (const name of ["media.js", "media-sources.js", "stories.js"]) {
  const path = `extension/${name}`;
  vm.runInContext(readFileSync(path, "utf8"), context);
}
const sources = context.PhotoPocketMediaSources;
const stories = context.PhotoPocketStories;
const cdn = "https://scontent.example.cdninstagram.com";
const origin = "https://www.instagram.com";

test("uses the largest validated direct video variant and retains its signed URL", () => {
  const video = {
    currentSrc: "blob:https://www.instagram.com/token",
    src: "",
    poster: `${cdn}/cover.jpg`,
    videoWidth: 720,
    querySelectorAll: () => [
      { src: `${cdn}/first.mp4?signature=first`, width: 640 },
      { src: "https://untrusted.example/full.mp4", width: 2160 },
      { src: `${cdn}/second.webm?signature=keep`, width: 1080 }
    ]
  };
  const item = sources.readVideo(video);
  assert.equal(item?.kind, "video");
  assert.equal(item?.url, `${cdn}/second.webm?signature=keep`);
  assert.equal(item?.previewUrl, `${cdn}/cover.jpg`);
  assert.equal(sources.readVideo({ ...video, querySelectorAll: () => [] }), null);
});

test("uses embedded media only for the requested post, in carousel order, and keeps unplayable slots empty", () => {
  const data = { posts: [
    { code: "other", video_url: `${cdn}/unrelated.mp4` },
    {
      code: "requested", user: { username: "photographer" }, taken_at: 1706745600,
      carousel_media: [
        { media_type: 1, image_versions2: { candidates: [{ url: `${cdn}/one.jpg`, width: 1080 }] } },
        { media_type: 2, image_versions2: { candidates: [{ url: `${cdn}/cover.jpg`, width: 1080 }] } },
        { media_type: 2, video_versions: [{ url: `${cdn}/three.mp4?token=exact`, width: 720 }] }
      ]
    }
  ] };
  const result = sources.embeddedPost([{ textContent: JSON.stringify(data) }], "requested");
  assert.equal(result.author, "photographer");
  assert.equal(result.date, "2024-02-01");
  assert.equal(result.complete, false);
  assert.equal(result.unavailableVideo, true);
  assert.deepEqual(Array.from(result.items, (item) => [item.index, item.kind, item.url]), [
    [1, "photo", `${cdn}/one.jpg`], [3, "video", `${cdn}/three.mp4?token=exact`]
  ]);
  assert.equal(sources.embeddedPost([{ textContent: JSON.stringify(data) }], "missing"), null);
});

test("fits a photo and a video cover into distinct carousel positions without saving the cover", () => {
  const bounds = (left) => ({ left, right: left + 300, top: 10, bottom: 310, width: 300, height: 300 });
  const medium = (tagName, left, filename, index) => ({
    tagName,
    currentSrc: filename.startsWith("blob:") ? filename : `${cdn}/${filename}`,
    src: "", naturalWidth: 300, videoWidth: 300, srcset: "", querySelectorAll: () => [],
    getBoundingClientRect: () => bounds(left),
    closest: (selector) => selector.includes("aria-posinset") ? { getAttribute: () => String(index) } : null
  });
  const inputs = [medium("IMG", 0, "one.jpg", 1), medium("IMG", 300, "cover.jpg", 2),
    medium("VIDEO", 300, "blob:https://www.instagram.com/id", 2), medium("IMG", 600, "three.jpg", 3)];
  const frame = sources.readFrame({ querySelectorAll: () => inputs }, { accepts: () => true });
  assert.deepEqual(Array.from(frame.items, (item) => [item.index, item.filename]), [[1, "one.jpg"], [3, "three.jpg"]]);
  assert.equal(frame.unavailableVideo, true);
});

test("limits story routes and accumulated viewer media to the same story owner or highlight", () => {
  const collection = stories.createStoryCollection();
  const visit = (path, filename) => collection.read(stories.storyReference(`${origin}${path}`), filename && {
    kind: "photo", filename, url: `${cdn}/${filename}`, previewUrl: `${cdn}/${filename}`
  });
  const first = visit("/stories/Photographer/123/", "one.jpg");
  assert.equal(first.current.code, "story-123");
  assert.equal(first.current.author, "photographer");
  const second = visit("/stories/photographer/124/", "two.jpg");
  assert.deepEqual(Array.from(second.photos, (item) => item.filename), ["one.jpg", "two.jpg"]);
  assert.equal(second.current.index, 2);
  const other = visit("/stories/other/125/", "third.jpg");
  assert.deepEqual(Array.from(other.photos, (item) => item.filename), ["third.jpg"]);
  const highlight = visit("/stories/highlights/900/", "four.jpg");
  assert.equal(highlight.current.code, "highlight-900");
  assert.deepEqual(Array.from(visit("/stories/highlights/900/", "five.jpg").photos, (item) => item.filename), ["four.jpg", "five.jpg"]);
  assert.equal(stories.storyReference(`${origin}/stories/photographer/`), null);
  assert.equal(stories.storyReference("https://lookalike.test/stories/photographer/123/"), null);
});

function scanFixture(path, assets, embedded, { withoutArticle = false } = {}) {
  const href = `${origin}${path}`;
  const node = (attributes) => ({
    getAttribute: (name) => attributes[name] || null
  });
  const permalink = node({ href: path });
  const author = node({ href: "/photographer/" });
  const time = { ...node({ datetime: "2025-07-04T12:43:00Z" }), closest: () => permalink };
  const buttons = [];
  const createElement = (tag) => {
    const element = {
      dataset: {}, style: {}, isConnected: true, addEventListener: (_, handler) => { element.onClick = handler; },
      setAttribute() {}, append() {}, remove() {}
    };
    if (tag === "button") buttons.push(element);
    return element;
  };
  const bounds = { left: 100, right: 500, top: 100, bottom: 500, width: 400, height: 400 };
  const placement = [];
  const mount = (host) => (element) => {
    placement.push(host);
    element.parentElement = host;
  };
  const mediaHost = {
    clientLeft: 0, clientTop: 0, scrollLeft: 0, scrollTop: 0, classList: { add() {}, remove() {} },
    getBoundingClientRect: () => bounds
  };
  mediaHost.append = mount(mediaHost);
  const media = assets.map((asset) => ({
    naturalWidth: 400, videoWidth: 400, querySelectorAll: () => [], getBoundingClientRect: () => bounds,
    parentElement: mediaHost, closest: () => null, ...asset
  }));
  const article = {
    tagName: withoutArticle ? "MAIN" : "ARTICLE", querySelector: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1280, bottom: 800, width: 1280, height: 800 }),
    querySelectorAll(selector) {
      if (selector === "img, video") return media;
      if (selector === "header a[href]") return [author];
      if (selector === "time" || selector === "time[datetime]") return [time];
      return [];
    }
  };
  article.prepend = mount(article);
  mediaHost.parentElement = article;
  const main = withoutArticle ? article : { querySelectorAll: (selector) => selector === "article" ? [article] : [] };
  let listener;
  let reloads = 0;
  const page = new URL(href);
  page.reload = () => { reloads++; };
  const runtime = { id: "fixture", onMessage: { addListener: (fn) => { listener = fn; } } };
  const fixture = vm.createContext({
    URL, AbortSignal, location: page, window: { addEventListener() {} }, setTimeout() {},
    getComputedStyle: () => ({ visibility: "visible", opacity: "1", display: "block" }),
    MutationObserver: class { observe() {} },
    document: {
      body: main, querySelector: () => main, createElement, addEventListener() {},
      querySelectorAll(selector) {
        if (selector.startsWith("script") && embedded) return [{ textContent: JSON.stringify(embedded) }];
        return main.querySelectorAll(selector);
      }
    },
    chrome: { runtime },
    PhotoPocketDownloadProgress: { start: () => ({ track() {}, finish() {}, prepare() {} }) }
  });
  for (const name of ["media.js", "media-sources.js", "profile-job.js", "content.js"]) {
    vm.runInContext(readFileSync(`extension/${name}`, "utf8"), fixture);
  }
  return {
    request: (type, rest = {}) => new Promise((resolve) => listener({ type, ...rest }, { id: "fixture" }, resolve)),
    click: (index = 0) => buttons[index].onClick({ isTrusted: true, preventDefault() {}, stopPropagation() {} }),
    reloads: () => reloads,
    runtime,
    fixture,
    button: buttons[0],
    buttons,
    placement,
    mediaHost
  };
}

test("a permalink without an article still mounts its actions beside the media", async () => {
  const post = scanFixture("/p/XYZ/", [{ tagName: "IMG", currentSrc: `${cdn}/one.jpg` }], undefined, { withoutArticle: true });
  assert.deepEqual(post.placement, [post.mediaHost]);
  await post.request("photo-pocket:scan");
  assert.deepEqual(post.placement, [post.mediaHost]);
});

test("a visible blob-only Reel reports unavailable video even if embedded data supplies a cover", async () => {
  const { request, button } = scanFixture("/reel/XYZ/", [{ tagName: "VIDEO", currentSrc: "blob:https://www.instagram.com/opaque" }], {
    shortcode: "XYZ", display_url: `${cdn}/cover.jpg`
  });
  const result = await request("photo-pocket:scan");
  assert.equal(result.photos.length, 0);
  assert.equal(result.unavailableVideo, true);
  assert.equal(button.disabled, true);
});

test("the post buttons submit the currently displayed photo or all photos in the carousel", async () => {
  const photos = ["one", "two", "three"].map((name) => `${cdn}/${name}.jpg`);
  const post = scanFixture("/p/XYZ/?img_index=2", [{ tagName: "IMG", currentSrc: photos[1] }], {
    code: "XYZ", carousel_media: [
      ...photos.map((display_url) => ({ display_url })),
      { media_type: 2, video_url: `${cdn}/video.mp4` }
    ]
  });
  assert.match(post.buttons[0].textContent, /下载单张/);
  assert.match(post.buttons[1].textContent, /下载此帖全部照片/);
  const submissions = [];
  post.runtime.sendMessage = async ({type, items}) => {
    assert.equal(type, "photo-pocket:download");
    submissions.push(items.map(({ url }) => url));
    return { queued: items.map(() => true) };
  };
  await post.click(0);
  await post.click(1);
  assert.deepEqual(submissions.map((urls) => Array.from(urls)), [[photos[1]], photos]);
});

test("post detail downloads photos whose records carry empty video fields", async () => {
  const first = `${cdn}/first.jpg`;
  const second = `${cdn}/second.jpg`;
  const post = scanFixture("/p/XYZ/?img_index=1", [{ tagName: "IMG", currentSrc: first }], {
    code: "XYZ", media_type: 8, carousel_media_count: 2,
    carousel_media: [
      { media_type: 1, display_url: first, video_versions: null },
      { is_video: false, display_url: second, video_url: null }
    ]
  });
  const submitted = [];
  post.runtime.sendMessage = async ({ items }) => {
    submitted.push(...Array.from(items, ({ url, index }) => [url, index]));
    return { saved: [true, true] };
  };
  await post.click(1);
  assert.deepEqual(submitted, [[first, 1], [second, 2]]);
});

test("a partial embedded carousel is not treated as the complete list", () => {
  const result = sources.embeddedPost([{ textContent: JSON.stringify({
    code: "XYZ", carousel_media_count: 3, carousel_media: [{ display_url: `${cdn}/one.jpg` }]
  }) }], "XYZ");
  assert.equal(result.complete, false);
});

test("download all requests no files when Instagram only exposes the first of five photos", async () => {
  const url = `${cdn}/one.jpg`;
  const post = scanFixture("/p/XYZ/", [{ tagName: "IMG", currentSrc: url }], {
    code: "XYZ", carousel_media_count: 5, carousel_media: [{ display_url: url }]
  });
  post.fixture.fetch = async (url) => ({ ok: false, url });
  const submitted = [];
  post.runtime.sendMessage = async (message) => {
    submitted.push(message.type);
    return { saved: [true] };
  };
  await post.click(1);
  assert.deepEqual(submitted, []);
  assert.match(post.buttons[1].textContent, /未读取完整/);
  await post.click(0);
  assert.deepEqual(submitted, ["photo-pocket:download"]);
});

test("a preview object cannot hide another payload's known carousel count", () => {
  const result = sources.embeddedPost([
    { textContent: JSON.stringify({ code: "XYZ", media_type: 8, carousel_media_count: 8 }) },
    { textContent: JSON.stringify({ code: "XYZ", display_url: `${cdn}/cover.jpg` }) }
  ], "XYZ");
  assert.equal(result.expected, 8);
  assert.equal(result.complete, false);
});

test("extracts five ordered photos from a response already loaded by the Instagram post viewer", () => {
  const photos = ["one", "two", "three", "four", "five"].map((name) => `${cdn}/${name}.jpg`);
  const payload = { data: { post: {
    code: "XYZ", media_type: 8, carousel_media_count: 5,
    carousel_media: photos.map((url) => ({ media_type: 1, image_versions2: { candidates: [{ url, width: 1080 }] } }))
  } } };
  const [record] = sources.completeCarousels(`for (;;);${JSON.stringify(payload)}`);
  assert.equal(record.code, "XYZ");
  assert.equal(record.expected, 5);
  assert.deepEqual(Array.from(record.items, (item) => item.url), photos);
  payload.data.post.carousel_media.pop();
  assert.equal(sources.completeCarousels(JSON.stringify(payload)).length, 0);
});

test("loads carousel photo data through the existing Instagram origin without a tab", async () => {
  const url = `${origin}/photographer/p/XYZ/`;
  const photo = `${cdn}/photo.jpg`;
  let fetched = 0;
  context.fetch = async (value, options) => {
    fetched++;
    assert.equal(value, url);
    assert.equal(options.credentials, "same-origin");
    return { ok: true, url, text: async () => "html" };
  };
  context.AbortSignal = AbortSignal;
  context.document = {
    createElement: () => ({ content: { querySelectorAll: () => [{ textContent: JSON.stringify({ code: "XYZ", display_url: photo }) }] } })
  };
  const result = await sources.readPostData({ code: "XYZ", permalink: "/photographer/p/XYZ/?img_index=2" }, origin);
  assert.equal(result.complete, true);
  assert.equal(result.items[0].url, photo);
  assert.equal(await sources.readPostData({ code: "XYZ", permalink: "https://other.test/p/XYZ/" }, origin), null);
  assert.equal(fetched, 1);
});

test("loads the complete carousel from Instagram's embed when the post page only has a cover", async () => {
  const code = "XYZ";
  const photos = ["one", "two", "three"].map((name) => `${cdn}/${name}.jpg`);
  const fetched = [];
  let blocked = false;
  const post = { __typename: "GraphSidecar", shortcode: code,
    edge_sidecar_to_children: { edges: photos.map((display_url) => ({ node: { display_url } })) } };
  context.AbortSignal = AbortSignal;
  context.fetch = async (url) => {
    fetched.push(url);
    const body = url.endsWith("/embed/")
      ? `requireLazy([], function() { load({ "contextJSON":${JSON.stringify(JSON.stringify({
          context: { type: "GraphSidecar", shortcode: code, copyright_blocked: blocked },
          gql_data: { shortcode_media: post }
        }))}}); });`
      : JSON.stringify({ code, display_url: photos[0], carousel_media_count: 3 });
    return { ok: true, url, text: async () => body };
  };
  context.document = {
    createElement: () => ({
      content: {},
      set innerHTML(body) {
        this.content.querySelectorAll = () => [{ textContent: body }];
      }
    })
  };
  const options = { allowEmbed: true, expected: 3 };
  const result = await sources.readPostData({ code }, origin, options);
  assert.equal(result.complete, true);
  assert.deepEqual(Array.from(result.items, (item) => item.url), photos);
  assert.deepEqual(fetched, [`${origin}/p/XYZ/embed/`]);
  blocked = true;
  const restricted = await sources.readPostData({ code }, origin, options);
  assert.equal(restricted.complete, false);
  assert.equal(restricted.items.length, 1);
});

test("the production page scan returns direct Reel video and per-item publication metadata", async () => {
  const video = `${cdn}/video.mp4?token=signed`;
  const { request } = scanFixture("/reel/XYZ/", [{ tagName: "VIDEO", currentSrc: video }]);
  const result = await request("photo-pocket:scan");
  assert.equal(result.photos.length, 1);
  assert.equal(result.photos[0].url, video);
  assert.equal(result.photos[0].kind, "video");
  assert.equal(result.photos[0].author, "photographer");
  assert.equal(result.photos[0].date, "2025-07-04");
  assert.equal(result.photos[0].time, "2025-07-04T12:43:00Z");
  assert.equal(result.photos[0].index, 1);
});

test("in-page download status distinguishes native saves and queued items and retains transfer guidance", () => {
  const result = { saved: [true, false, false], queued: [false, true, false], error: "请重新授权。" };
  assert.equal(sources.downloadStatus(result, 3), "已保存 1 项，已提交 1 项，1 项失败。请重新授权。");
});

test("a stale post button becomes a refresh action after the extension is reloaded", async () => {
  const post = scanFixture("/p/XYZ/?img_index=2", [{ tagName: "IMG", currentSrc: `${cdn}/one.jpg` }]);
  post.runtime.id = undefined;
  post.runtime.sendMessage = () => { throw new Error("Extension context invalidated."); };
  await post.click();
  assert.equal(post.button.textContent, "点击刷新页面后重试");
  assert.equal(post.button.disabled, false);
  assert.equal(post.reloads(), 0);
  await post.click();
  assert.equal(post.reloads(), 1);
});

test("a download without a response can be distinguished from a media rejection", () => {
  assert.equal(sources.downloadStatus(undefined, 2), "下载后台未响应，请重试。");
});

test("the post button opens the required media permissions and can then submit again", async () => {
  const post = scanFixture("/p/XYZ/", [{ tagName: "IMG", currentSrc: `${cdn}/one.jpg` }]);
  const messages = [];
  post.runtime.sendMessage = async ({ type }) => {
    messages.push(type);
    if (type === "photo-pocket:media-settings") return { ok: true };
    return messages.length === 1 ? { queued: [false], action: "authorize-media", error: "请授权。" }
      : { queued: [true] };
  };
  await post.click();
  assert.equal(post.button.textContent, "打开媒体授权设置");
  assert.equal(post.button.disabled, false);
  await post.click();
  assert.equal(post.button.textContent, "授权后点击重试");
  await post.click();
  assert.match(post.button.textContent, /已提交 1 项/);
  assert.deepEqual(messages, ["photo-pocket:download", "photo-pocket:media-settings", "photo-pocket:download"]);
});

test("a missing carousel source does not discard the exact post's other direct media", async () => {
  const photo = `${cdn}/one.jpg`;
  const video = `${cdn}/three.mp4?token=signed`;
  const { request } = scanFixture("/p/XYZ/", [{ tagName: "IMG", currentSrc: photo }], {
    code: "XYZ", carousel_media: [
      { media_type: 1, display_url: photo },
      { media_type: 2 },
      { media_type: 2, video_url: video }
    ]
  });
  const result = await request("photo-pocket:scan");
  assert.deepEqual(Array.from(result.photos, ({ index, url }) => [index, url]), [[1, photo], [3, video]]);
  assert.equal(result.unavailableVideo, true);
});

test("batch website reads accept an HTTP date in Retry-After", async () => {
  const until = Math.ceil((Date.now() + 90000) / 1000) * 1000;
  context.AbortSignal = AbortSignal;
  context.fetch = async (url) => ({
    url, ok: false, status: 429, headers: new Headers({ "Retry-After": new Date(until).toUTCString() })
  });
  await assert.rejects(sources.readBatchPostData({ code: "XYZ" }, origin), (error) => {
    assert.equal(error.name, "InstagramRateLimit");
    assert.equal(error.retryAt, until);
    return true;
  });
});
