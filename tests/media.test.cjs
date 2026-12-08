const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

const context = vm.createContext({ URL, TextEncoder });
const cdn = "https://scontent.example.cdninstagram.com";
const facebook = "https://instagram.example.fbcdn.net";
const page = "https://www.instagram.com";
const run = (file) => vm.runInContext(readFileSync(`extension/${file}`, "utf8"), context);
run("media.js");
const media = context.PhotoPocketMedia;

test("recognizes Instagram image posts by their permalink", () => {
  assert.equal(media.postCode("/p/AbC_12/?img_index=2", page), "AbC_12");
  assert.equal(media.postCode("/someone/p/AbC-12/", page), "AbC-12");
  assert.equal(media.postCode("/reel/video123/", page), "video123");
  assert.equal(media.postCode("https://lookalike.test/p/AbC_12/", page), null);
});

test("accepts only HTTPS photo files on Instagram media hosts", () => {
  assert.ok(media.photoUrl(`${cdn}/photo.jpg?token=123`));
  assert.ok(media.photoUrl(`${facebook}/photo.webp`));
  assert.equal(media.photoUrl("https://evil.fbcdn.net/photo.jpg"), null);
  assert.equal(media.photoUrl("https://cdninstagram.com.lookalike.test/photo.jpg"), null);
  assert.equal(media.photoUrl(`${cdn}/video.mp4`), null);
  assert.equal(media.mediaUrl(`${cdn}/video.mp4`).kind, "video");
  assert.equal(media.photoUrl(`${cdn}:8443/photo.jpg`), null);
});

test("selects the largest page-provided version without dropping signed query parameters", () => {
  const src = `${cdn}/a.jpg?width=320`;
  const larger = `${cdn}/a.jpg?width=1080&token=signed`;
  const image = { currentSrc: src, src, srcset: `${src} 320w, ${larger} 1080w`, naturalWidth: 320 };
  assert.equal(media.bestPhoto(image).url, larger);
  assert.equal(media.bestPhoto(image).quality, 1080);
});

test("identifies transformed variants and preserves the file type in download paths", () => {
  const first = media.photoUrl(`${cdn}/s320/a.webp?a=1`);
  const second = media.photoUrl(`${facebook}/s1080/a.webp?b=2`);
  assert.equal(media.photoKey("AbC", first), media.photoKey("AbC", second));
  assert.notEqual(media.photoKey("Def", first), media.photoKey("AbC", first));
  assert.equal(media.downloadFile("AbC", first), "Instagram/AbC/a.webp");
  assert.equal(media.downloadFile("../unsafe", first), null);
});

test("accepts Instagram HEIC and HEIF photos and keeps their original extensions", () => {
  for (const extension of ["heic", "heif"]) {
    const url = `${cdn}/full-resolution.${extension}?signature=retained`;
    const asset = media.photoUrl(url);
    assert.equal(asset?.kind, "photo");
    assert.equal(asset.href, url);
    assert.equal(media.downloadFile("AbC", asset), `Instagram/AbC/full-resolution.${extension}`);
  }
});

test("queues approved images independently and returns the outcome for each item", async () => {
  const messages = [];
  const calls = [];
  context.chrome = {
    runtime: { id: "fixture-extension", getURL: (path) => `chrome-extension://fixture-extension/${path}`, onMessage: { addListener: (listener) => messages.push(listener) } },
    tabs: { onRemoved: { addListener() {} } },
    storage: { local: { get: async () => ({}) } },
    downloads: { download: async (options) => {
      calls.push(options);
      if (options.url.includes("unavailable")) throw new Error("Unavailable");
      return 123;
    }}
  };
  context.importScripts = (...files) => files.forEach(run);
  run("background.js");
  const sender = { id: "fixture-extension", frameId: 0, url: `${page}/p/AbC/`, tab: { id: 7 } };
  const items = [
    { code: "AbC", url: `${cdn}/a.jpg` },
    { code: "AbC", url: `${cdn}/unavailable.jpg` },
    { code: "AbC", url: "https://lookalike.test/b.jpg" }
  ];
  const response = await new Promise((resolve) => {
    assert.equal(messages[0]({ type: "photo-pocket:download", items }, sender, resolve), true);
  });
  assert.deepEqual(Array.from(response.queued), [true, false, false]);
  assert.equal(calls[0].filename, "Instagram/AbC/a.jpg");
  assert.equal(calls.length, 2);
  assert.equal(messages[0]({ type: "photo-pocket:download", items }, { ...sender, url: "https://other.test" }), undefined);

  const request = { type: "photo-pocket:batch", key: "profile:sample.photographer", action: "status", nonce: "navigation" };
  const navigated = { ...sender, url: `${page}/earlier/`, tab: { id: 7, url: `${page}/sample.photographer/` } };
  const profile = await new Promise((resolve) => {
    assert.equal(messages[0](request, navigated, resolve), true);
  });
  assert.equal(profile.view.status, "idle");
  const previous = { ...request, key: "profile:earlier", pageUrl: `${page}/earlier/` };
  let wrongProfile;
  messages[0](previous, navigated, (result) => { wrongProfile = result; });
  assert.match(wrongProfile.error, /主页已切换/);

  const searched = [];
  context.chrome.downloads.search = async ({ id }) => {
    searched.push(id);
    return [{ id, state: "in_progress", bytesReceived: 24, totalBytes: 100, filename: "/private/file",
      byExtensionId: id === 123 ? "fixture-extension" : "another-extension" }];
  };
  const transfer = await new Promise((resolve) => {
    assert.equal(messages[0]({ type: "photo-pocket:download-progress", ids: [123, 123, 99] }, sender, resolve), true);
  });
  assert.deepEqual(searched, [123, 99]);
  assert.equal(transfer[123].bytesReceived, 24);
  assert.equal(transfer[123].filename, undefined);
  assert.equal(transfer[99].bytesReceived, undefined);
  assert.equal(messages[0]({ type: "photo-pocket:profile-open", code: "AbC", workflow: "bulk" }, navigated), undefined);
});

test("validates download subfolders and formats filenames using the selected naming style", () => {
  const photo = media.photoUrl(`${cdn}/original.webp`);
  const settings = {
    folder: "摄影/Instagram",
    naming: "sequence",
    profileFolders: true
  };
  assert.equal(media.downloadFile("AbC", photo, settings, "some.photographer", 3),
    "摄影/Instagram/some.photographer/AbC/AbC_003.webp");
  assert.equal(media.downloadFile("AbC", photo, { ...settings, naming: "prefixed", profileFolders: false }, "", 1),
    "摄影/Instagram/AbC/AbC_original.webp");
  for (const unsafe of ["../path", "/tmp/photos", "C:/Pictures", "foo/CON", "foo//bar", "C:\\Pictures"]) {
    assert.equal(media.downloadFolder(unsafe), null);
  }
  assert.equal(media.downloadFolder(""), "");
});
