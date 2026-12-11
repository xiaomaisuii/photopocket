const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");

function popup({ items = [], destination = "downloads" } = {}) {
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
      showDefaultFolder: () => { actions.push(["default"]); }
    }
  };
  const context = vm.createContext({ chrome, document: { getElementById: (id) => nodes.get(id) } });
  vm.runInContext(readFileSync("extension/popup.js", "utf8"), context);
  return { actions, clickFolder: () => nodes.get("open-download-folder").click() };
}

test("opens the most recent completed PhotoPocket file's folder", async () => {
  const ui = popup({ items: [
    { id: 45 },
    { id: 44, byExtensionId: "another-extension" },
    { id: 43, byExtensionId: "photopocket" },
    { id: 42, byExtensionId: "photopocket" }
  ] });
  await ui.clickFolder();
  assert.deepEqual(ui.actions, [["search"], ["show", 43]]);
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
