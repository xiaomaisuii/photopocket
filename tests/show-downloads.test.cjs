const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");

function background({ items = {}, recent = [], destination = "downloads", localPath = "", lastLocalPath = "", showError = null, showLastError = null, folderHandle = null } = {}) {
  const actions = [];
  let listener;
  const runtime = {
    id: "photopocket",
    getURL: (path) => "chrome-extension://photopocket/" + path,
    onMessage: { addListener: (callback) => { listener = callback; } },
    lastError: null
  };
  const chrome = {
    storage: {
      local: { get: async () => ({ downloadSettings: { destination, localPath } }) },
      session: { get: async () => ({ photoPocketLastLocalPath: lastLocalPath }) }
    },
    runtime,
    tabs: { create: async ({ url }) => { actions.push(["tab", url]); } },
    downloads: {
      search: async (query) => {
        if ("id" in query) return items[query.id] ? [items[query.id]] : [];
        assert.equal(query.state, "complete");
        assert.equal(query.orderBy[0], "-endTime");
        actions.push(["search"]);
        return recent;
      },
      show: (id) => {
        actions.push(["show", id]);
        if (showError) throw showError;
        runtime.lastError = showLastError ? { message: showLastError } : null;
      },
      showDefaultFolder: () => { actions.push(["default"]); }
    }
  };
  const context = vm.createContext({ chrome, console, TextEncoder, TextDecoder, URL, URLSearchParams, setTimeout, clearTimeout });
  context.importScripts = (...files) => files.forEach((file) => {
    vm.runInContext(readFileSync(`extension/${file}`, "utf8"), context);
  });
  vm.runInContext(readFileSync("extension/background.js", "utf8"), context);
  if (folderHandle) {
    context.PhotoPocketOutput.folderHandle = async () => folderHandle;
  }
  const send = (type, message = {}) => new Promise((resolve) => {
    const sender = { id: "photopocket", url: "chrome-extension://photopocket/popup.html" };
    assert.equal(listener({ type, ...message }, sender, resolve), true);
  });
  return {
    actions,
    reveal: context.PhotoPocketReveal,
    send: (message) => send("photo-pocket:show-downloads", message),
    sendHistory: () => send("photo-pocket:download-history"),
    sendSaveSettings: () => send("photo-pocket:save-settings"),
    sendProgress: (ids) => send("photo-pocket:download-progress", { ids })
  };
}

const own = (id, endTime, filename = "/Users/test/Downloads/Instagram/creator/photo.jpg") =>
  ({ id, endTime, filename, state: "complete", exists: true, byExtensionId: "photopocket", bytesReceived: 10, totalBytes: 10 });

test("reveals the newest finished file from the given download ids", async () => {
  const ui = background({ items: {
    7: own(7, "2027-01-01T10:00:00.000Z"),
    8: own(8, "2027-01-01T10:00:05.000Z"),
    9: { ...own(9), state: "in_progress" }
  } });
  assert.deepEqual({ ...(await ui.send({ ids: [7, 8, 9] })) }, {
    ok: true,
    action: "show",
    folder: "/Users/test/Downloads/Instagram/creator",
    path: "/Users/test/Downloads/Instagram/creator/photo.jpg"
  });
  assert.deepEqual(ui.actions, [["show", 8]]);
});

test("falls back to the latest PhotoPocket download, then Chrome's default folder", async () => {
  const recent = background({ recent: [{ ...own(44), byExtensionId: "another" }, own(43), own(42)] });
  assert.deepEqual({ ...(await recent.send({ ids: [99] })) }, {
    ok: true,
    action: "show",
    folder: "/Users/test/Downloads/Instagram/creator",
    path: "/Users/test/Downloads/Instagram/creator/photo.jpg"
  });
  assert.deepEqual(recent.actions, [["search"], ["show", 43]]);
  const empty = background();
  assert.deepEqual({ ...(await empty.send({})) }, { ok: true, action: "default", folder: "", path: "" });
  assert.deepEqual(empty.actions, [["search"], ["default"]]);
});

test("falls back to Chrome's default folder when chrome.downloads.show fails", async () => {
  const throwing = background({ items: { 7: own(7, "2027-01-01T10:00:00.000Z") }, showError: new Error("blocked") });
  assert.deepEqual({ ...(await throwing.send({ ids: [7] })) }, { ok: true, action: "default", folder: "", path: "" });
  assert.deepEqual(throwing.actions, [["show", 7], ["default"]]);

  const withLastError = background({ items: { 7: own(7, "2027-01-01T10:00:00.000Z") }, showLastError: "missing" });
  assert.deepEqual({ ...(await withLastError.send({ ids: [7] })) }, { ok: true, action: "default", folder: "", path: "" });
  assert.deepEqual(withLastError.actions, [["show", 7], ["default"]]);
});

test("reports custom local folder and last saved path without opening a tab from background", async () => {
  const plain = background({ destination: "directory" });
  assert.deepEqual({ ...(await plain.send({ ids: [1] })) }, { ok: true, action: "directory", folder: "", path: "" });
  assert.deepEqual(plain.actions, []);

  const named = background({ destination: "directory", folderHandle: { name: "Photos" } });
  assert.deepEqual({ ...(await named.send({ ids: [1] })) }, { ok: true, action: "directory", folder: "Photos", path: "Photos" });
  assert.deepEqual(named.actions, []);

  const configured = background({
    destination: "directory",
    localPath: "/Users/me/Photos",
    lastLocalPath: "/Users/me/Photos/a.jpg",
    folderHandle: { name: "Photos" }
  });
  assert.deepEqual({ ...(await configured.send({ ids: [1] })) }, {
    ok: true,
    action: "directory",
    folder: "/Users/me/Photos",
    path: "/Users/me/Photos/a.jpg"
  });
  assert.deepEqual(configured.actions, []);
});

test("download history, save settings, and download progress filename messages work", async () => {
  const ui = background({ items: { 12: own(12, "2027-01-01T10:00:00.000Z", "/Users/test/Downloads/pic.jpg") } });
  assert.deepEqual({ ...(await ui.sendHistory()) }, { ok: true });
  assert.deepEqual({ ...(await ui.sendSaveSettings()) }, { ok: true });
  assert.deepEqual(ui.actions, [
    ["tab", "chrome://downloads/"],
    ["tab", "chrome-extension://photopocket/options.html#save-location"]
  ]);
  const progress = await ui.sendProgress([12]);
  assert.deepEqual({ ...progress[12] }, {
    state: "complete",
    bytesReceived: 10,
    totalBytes: 10,
    filename: "/Users/test/Downloads/pic.jpg"
  });
});

test("describe formats all reveal outcomes cleanly", () => {
  const { describe } = background().reveal;
  assert.equal(describe(null), "无法打开下载文件夹，可点「下载记录」查看。");
  assert.equal(describe({ ok: false }), "无法打开下载文件夹，可点「下载记录」查看。");
  assert.equal(describe({ ok: true, action: "default", folder: "" }), "已打开 Chrome 默认下载文件夹。");
  assert.equal(describe({ ok: true, action: "directory", folder: "" }), "文件已写入授权的本地文件夹，Chrome 无法直接打开它，请在访达或资源管理器中打开。");
  assert.equal(describe({ ok: true, action: "directory", folder: "Photos" }), "文件已写入自选文件夹「Photos」，Chrome 无法直接打开它，请在访达或资源管理器中打开。");
  assert.equal(describe({ ok: true, action: "directory", folder: "/Users/me/Photos", path: "/Users/me/Photos/a.jpg" }),
    "最后保存：/Users/me/Photos/a.jpg（自选文件夹无法由浏览器直接唤起访达，可复制路径在访达按 ⌘⇧G 打开）");
  assert.equal(describe({ ok: true, action: "show", folder: "" }), "已请求系统打开下载文件夹。");
  assert.equal(describe({ ok: true, action: "show", folder: "/Users/test/Downloads" }), "已打开文件夹：/Users/test/Downloads");
  assert.equal(describe({ ok: true, action: "show", folder: "/Users/test/Downloads/Instagram/creator" }),
    "已打开文件夹：/Users/test/Downloads/Instagram/creator");
});
