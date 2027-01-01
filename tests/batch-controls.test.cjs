const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

const context = vm.createContext({});
vm.runInContext(readFileSync("extension/download-progress.js", "utf8"), context);
vm.runInContext(readFileSync("extension/batch-controls.js", "utf8"), context);

function taskView() {
  const elements = new Map();
  const root = {
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, {});
      return elements.get(selector);
    }
  };
  return { render: context.PhotoPocketBatchControls.mount(root), get: root.querySelector };
}

test("restored paused job exposes continue and cancel without reporting queued files as saved", () => {
  const { render, get } = taskView();
  render({ status: "paused", cursor: 2, total: 5, totals: { saved: 4, queued: 3, failed: 1, skipped: 1 }, failures: 1 });
  assert.equal(get("[data-batch-progress]").value, 2);
  assert.equal(get("[data-batch-progress]").max, 5);
  assert.equal(get("[data-batch-saved]").textContent, "4");
  assert.equal(get("[data-batch-media-progress]").value, 4);
  assert.equal(get("[data-batch-media-progress]").max, 8);
  assert.equal(get("[data-batch-queued]").textContent, "3");
  assert.equal(get("[data-batch-failed]").textContent, "1");
  assert.equal(get("[data-batch-skipped]").textContent, "1");
  assert.equal(get("[data-batch-pause]").hidden, true);
  assert.equal(get("[data-batch-resume]").hidden, false);
  assert.equal(get("[data-batch-cancel]").hidden, false);
  assert.equal(get("[data-batch-retry]").hidden, true);
});

test("running jobs can pause and completed jobs can retry incomplete posts", () => {
  const { render, get } = taskView();
  const active = { status: "running", cursor: 1, total: 3, totals: {}, failures: 0 };
  render(active);
  assert.equal(get("[data-batch-pause]").hidden, false);
  assert.equal(get("[data-batch-resume]").hidden, true);
  assert.equal(get("[data-batch-retry]").hidden, true);
  const complete = { ...active, status: "complete", cursor: 3 };
  render({ ...complete, failures: 1 }, true);
  assert.equal(get("[data-batch-retry]").hidden, false);
  assert.equal(get("[data-batch-retry]").disabled, true);
  assert.equal(get("[data-batch-cancel]").hidden, true);
  render(complete);
  assert.equal(get("[data-batch-retry]").hidden, true);
});

test("download folder shortcut appears once any media has been saved", () => {
  const { render, get } = taskView();
  render({ status: "running", cursor: 1, total: 3, totals: { queued: 2 }, failures: 0 });
  assert.equal(get("[data-batch-folder]").hidden, true);
  render({ status: "running", cursor: 2, total: 3, totals: { saved: 1, queued: 1 }, failures: 0 });
  assert.equal(get("[data-batch-folder]").hidden, false);
});
