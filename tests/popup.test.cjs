const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");

function popup({ items = [], destination = "downloads", showDefaultError = null } = {}) {
  const html = readFileSync("extension/popup.html", "utf8");
  const nodes = new Map(Array.from(html.matchAll(/ id="([^"]+)"/g), ([, id]) => [id, {
    dataset: {},
    addEventListener(type, callback) { this[type] = callback; },
    querySelectorAll: () => [],
    replaceChildren() {}
  }]));
  const actions = [];
  const chrome = {
    storage: { local: { get: async () => ({ downloadSettings: { destination } }) } },
    runtime: { id: "photopocket", getURL: (path) => "chrome-extension://photopocket/" + path },
    tabs: {
      query: async () => [{ url: "https://example.com/" }],
      create: async ({ url }) => { actions.push(["tab", url]); }
    },
    downloads: {
      search: async (query) => {
        assert.equal(query.state, "complete");
        assert.equal(query.exists, true);
        assert.equal(query.orderBy[0], "-endTime");
        actions.push(["search"]);
        return items;
      },
      show: (id) => { actions.push(["show", id]); },
      showDefaultFolder: () => {
        if (showDefaultError) throw showDefaultError;
        actions.push(["default"]);
      }
    }
  };
  const context = vm.createContext({ chrome, document: { getElementById: (id) => nodes.get(id) } });
  vm.runInContext(readFileSync("extension/reveal.js", "utf8"), context);
  vm.runInContext(readFileSync("extension/popup.js", "utf8"), context);
  return { actions, nodes, clickFolder: () => nodes.get("open-download-folder").click() };
}

test("opens the most recent completed PhotoPocket file's folder", async () => {
  const ui = popup({ items: [
    { id: 45, state: "complete", exists: true, endTime: "2027-01-01T10:00:05.000Z" },
    { id: 44, state: "complete", exists: true, endTime: "2027-01-01T10:00:04.000Z", byExtensionId: "another-extension" },
    { id: 43, state: "complete", exists: true, endTime: "2027-01-01T10:00:03.000Z", byExtensionId: "photopocket", filename: "/Users/test/Downloads/a.jpg" },
    { id: 42, state: "complete", exists: true, endTime: "2027-01-01T10:00:02.000Z", byExtensionId: "photopocket", filename: "/Users/test/Downloads/b.jpg" }
  ] });
  await ui.clickFolder();
  assert.deepEqual(ui.actions, [["search"], ["show", 43]]);
  assert.equal(ui.nodes.get("download-folder-status").textContent, "");
  assert.equal(ui.nodes.get("open-download-folder").disabled, false);
});

test("opens Chrome's default downloads folder when there is no PhotoPocket download", async () => {
  const ui = popup();
  await ui.clickFolder();
  assert.deepEqual(ui.actions, [["search"], ["default"]]);
});

test("uses the custom download location settings when a directory destination is selected", async () => {
  const ui = popup({ destination: "directory" });
  await ui.clickFolder();
  assert.deepEqual(ui.actions, [["tab", "chrome-extension://photopocket/options.html#save-location"]]);
});

test("folder button reports when the folder cannot be opened", async () => {
  const ui = popup({ showDefaultError: new Error("failed") });
  await ui.clickFolder();
  assert.equal(ui.nodes.get("download-folder-status").textContent, "无法打开下载文件夹，请重试。");
  assert.equal(ui.nodes.get("open-download-folder").disabled, false);
});
