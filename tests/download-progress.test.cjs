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
