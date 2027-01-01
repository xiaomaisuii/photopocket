const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

const context = vm.createContext({});
vm.runInContext(readFileSync("extension/download-progress.js", "utf8"), context);
const { summarize } = context.PhotoPocketDownloadProgress;

test("queued media uses download bytes and remains active until Chrome finishes", () => {
  const result = { ids: [17, 18], queued: [true, true] };
  const active = summarize(2, result, {
    17: { state: "complete" }, 18: { state: "in_progress", bytesReceived: 25, totalBytes: 100 }
  });
  assert.equal(active.saved, 1);
  assert.equal(active.active, 1);
  assert.equal(active.value, 1.25);
  assert.equal(summarize(2, result, { 17: { state: "complete" }, 18: { state: "interrupted" } }).failed, 1);
});

test("all ZIP entries follow their shared download, and size-less transfers stay indeterminate", () => {
  const result = { ids: [31, 31, null], saved: [false, false, true] };
  assert.equal(summarize(3, result, { 31: { state: "in_progress", bytesReceived: 500, totalBytes: -1 } }).value, null);
  const done = summarize(3, result, { 31: { state: "complete" } });
  assert.equal(done.saved, 3);
  assert.equal(done.active, 0);
  assert.equal(done.value, 3);
});

test("summarize exposes the last completed Chrome filename or local lastPath", () => {
  const chromeResult = { ids: [1, 2], queued: [true, true] };
  const fromChrome = summarize(2, chromeResult, {
    1: { state: "complete", filename: "/Users/test/Downloads/first.jpg" },
    2: { state: "complete", filename: "/Users/test/Downloads/second.jpg" }
  });
  assert.equal(fromChrome.lastPath, "/Users/test/Downloads/second.jpg");

  const localResult = { ids: [null], saved: [true], lastPath: "/Users/test/Photos/last.jpg" };
  const fromLocal = summarize(1, localResult, {});
  assert.equal(fromLocal.lastPath, "/Users/test/Photos/last.jpg");
});

test("track renders saved path by default and hides it when showSavedPath is false", async () => {
  function makeNode(tag) {
    const node = {
      tag,
      className: "",
      textContent: "",
      hidden: false,
      isConnected: true,
      children: [],
      attrs: {},
      classSet: new Set(),
      classList: {
        add(name) { node.classSet.add(name); node.className = [...node.classSet].join(" "); },
        contains(name) { return node.classSet.has(name); }
      },
      setAttribute(key, value) { node.attrs[key] = value; },
      removeAttribute(key) { delete node.attrs[key]; },
      append(...items) { node.children.push(...items); },
      addEventListener() {},
      remove() { node.isConnected = false; },
      querySelector(selector) {
        const cls = selector.startsWith(".") ? selector.slice(1) : "";
        for (const child of node.children) {
          const classes = String(child.className || "").split(/\s+/).filter(Boolean);
          if (cls && (child.classSet?.has(cls) || classes.includes(cls))) return child;
          const nested = child.querySelector?.(selector);
          if (nested) return nested;
        }
        return null;
      }
    };
    return node;
  }

  function runWithResult(result) {
    const domContext = vm.createContext({
      document: { createElement: makeNode, querySelector: () => null, body: makeNode("body") },
      setTimeout: () => 1,
      clearTimeout() {}
    });
    vm.runInContext(readFileSync("extension/download-progress.js", "utf8"), domContext);
    const host = makeNode("div");
    const progress = domContext.PhotoPocketDownloadProgress.start("准备中", host, { folder: true });
    return progress.track(result, 1).then(() => host.children[0]);
  }

  const shownRow = await runWithResult({ ids: [null], saved: [true], lastPath: "/Users/test/Photos/a.jpg" });
  const shownPath = shownRow.querySelector(".photopocket-progress-path");
  assert.ok(shownPath);
  assert.equal(shownPath.textContent, "最后保存：/Users/test/Photos/a.jpg");
  assert.equal(shownRow.classList.contains("is-done"), true);

  const hiddenRow = await runWithResult({
    ids: [null], saved: [true], lastPath: "/Users/test/Photos/a.jpg", showSavedPath: false
  });
  assert.equal(hiddenRow.querySelector(".photopocket-progress-path"), null);
  assert.equal(hiddenRow.classList.contains("is-done"), false);

  const domChrome = vm.createContext({
    chrome: { runtime: { sendMessage: async () => ({ 1: { state: "complete", filename: "/Users/test/Downloads/a.jpg" } }) } },
    document: { createElement: makeNode, querySelector: () => null, body: makeNode("body") },
    setTimeout: () => 1,
    clearTimeout() {}
  });
  vm.runInContext(readFileSync("extension/download-progress.js", "utf8"), domChrome);
  const chromeHost = makeNode("div");
  await domChrome.PhotoPocketDownloadProgress.start("准备中", chromeHost, { folder: true })
    .track({ ids: [1], queued: [true], showSavedPath: false }, 1);
  const chromeRow = chromeHost.children[0];
  assert.equal(chromeRow.querySelector(".photopocket-progress-path"), null);
  assert.equal(chromeRow.classList.contains("is-done"), true);
  assert.ok(chromeRow.querySelector(".photopocket-progress-folder"));
  assert.equal(chromeRow.querySelector(".photopocket-progress-copy"), null);
});
