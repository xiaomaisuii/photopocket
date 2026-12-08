const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

function dashboard(previous) {
  function nodes() {
    const elements = new Map();
    return function get(name) {
      if (!elements.has(name)) {
        const listeners = new Map();
        elements.set(name, {
          value: "",
          addEventListener: (event, callback) => listeners.set(event, callback),
          fire: (event) => listeners.get(event)?.({ preventDefault() {} })
        });
      }
      return elements.get(name);
    };
  }

  const get = nodes();
  const task = nodes();
  get("batch-task").querySelector = task;
  const started = [];
  let resumed = 0;
  const context = vm.createContext({
    URL,
    document: { getElementById: get },
    window: { addEventListener() {} },
    PhotoPocketBatch: {
      MAX_ENTRIES: 1000,
      createController({ onState }) {
        return {
          restore: async () => onState(previous),
          start: async (entries, options) => started.push(JSON.parse(JSON.stringify({ entries, options }))),
          resume: async () => resumed++
        };
      }
    }
  });
  for (const file of ["media.js", "link-import.js", "media-sources.js", "profile-job.js", "download-progress.js", "batch-controls.js", "batch.js"]) {
    vm.runInContext(readFileSync(`extension/${file}`, "utf8"), context);
  }
  return { get, task, started, resumed: () => resumed };
}

const cleanState = { status: "idle", total: 0, cursor: 0, totals: {}, failures: 0 };
const letRestoreSettle = () => new Promise(setImmediate);

test("submits pasted and imported unique links with the selected download options", async () => {
  const { get, started } = dashboard(cleanState);
  await letRestoreSettle();
  get("link-text").value = "https://instagram.com/p/Cat/?tracking=abc\n";
  get("link-text").fire("input");
  get("link-file").files = [{ name: "links.CSV", text: async () => [
    "label,link",
    'cat,"https://www.instagram.com/p/Cat/"',
    'dog,"https://www.instagram.com/reel/Dog/"'
  ].join("\n") }];
  await get("link-file").fire("change");
  get("link-media").value = "video";
  get("link-format").value = "zip";
  await get("link-form").fire("submit");
  assert.deepEqual(started, [{
    entries: [{ code: "Cat", kind: "post" }, { code: "Dog", kind: "reel" }],
    options: { media: "video", format: "zip" }
  }]);
});

test("restores a paused task and resumes without reimporting the links", async () => {
  const { get, task, resumed } = dashboard({
    ...cleanState, status: "paused", total: 4, cursor: 1,
    options: { media: "photo", format: "zip" }
  });
  await letRestoreSettle();
  assert.equal(get("link-fields").disabled, true);
  assert.equal(get("link-media").value, "photo");
  assert.equal(get("link-format").value, "zip");
  assert.equal(task("[data-batch-resume]").hidden, false);
  await task("[data-batch-resume]").fire("click");
  assert.equal(resumed(), 1);
});
