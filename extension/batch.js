(() => {
  const { parse } = PhotoPocketLinkImport;
  const { readBatchPostData } = PhotoPocketMediaSources;
  const { postReport } = PhotoPocketProfileJob;
  const { isActive, mount } = PhotoPocketBatchControls;
  const { createController, MAX_ENTRIES } = PhotoPocketBatch;
  const get = (id) => document.getElementById(id);
  const form = get("link-form");
  const fields = get("link-fields");
  const text = get("link-text");
  const input = get("link-file");
  const media = get("link-media");
  const format = get("link-format");
  const start = get("start-batch");
  const count = get("link-count");
  const importFeedback = get("import-feedback");
  const error = get("task-error");
  const actionErrors = {
    restore: "无法读取上次任务，请重新打开此页。",
    start: "无法启动任务，请重试。",
    pause: "无法暂停任务，请重试。",
    resume: "无法继续任务，请重试。",
    retry: "无法重试失败项，请重试。",
    cancel: "无法取消任务，请重试。"
  };

  let state = { status: "idle", cursor: 0, total: 0, totals: {}, failures: 0 };
  let draft = parse("");
  let ready = false;
  let busy = false;
  let importing = false;
  const renderTask = mount(get("batch-task"), (action) => action === "folder" ? showFolder() : run(action));
  const controller = createController({
    key: "links", onState: updateState,
    readEntry: async (entry, signal) =>
      postReport(await readBatchPostData(entry, "https://www.instagram.com", {
        credentials: "include", signal, allowEmbed: true, photosOnly: state.options?.media === "photo"
      }))
  });

  function updateState(next) {
    state = next;
    if (next.options && (!ready || isActive(next.status))) {
      media.value = next.options.media;
      format.value = next.options.format;
    }
    render();
  }

  function render() {
    const active = isActive(state.status);
    const size = draft.entries.length;
    fields.disabled = !ready || active || busy || importing;
    start.disabled = fields.disabled || size === 0 || size > MAX_ENTRIES;
    const details = [active && !size ? `本次任务已提交 ${state.total} 条链接` : `${size} 条有效链接`];
    if (draft.duplicates) details.push(`${draft.duplicates} 条重复`);
    if (draft.invalid) details.push(`${draft.invalid} 条无法识别`);
    if (size > MAX_ENTRIES) details.push(`每个任务最多 ${MAX_ENTRIES} 条`);
    count.textContent = details.join(" · ");
    if (ready) renderTask(state, busy || importing);
  }

  function showError(message) {
    error.textContent = message;
    error.hidden = !message;
  }

  async function showFolder() {
    showError("");
    try {
      const shown = await PhotoPocketReveal.reveal();
      if (shown.action === "directory") {
        await chrome.tabs.create({ url: chrome.runtime.getURL("options.html#save-location") });
      }
    } catch {
      showError("无法打开下载文件夹，可在 Chrome 下载记录查看。");
    }
  }

  async function run(action, ...args) {
    if (busy || importing) return;
    busy = true;
    showError("");
    render();
    try {
      await controller[action](...args);
      if (action === "restore") ready = true;
    } catch (failure) {
      showError(failure?.message || actionErrors[action]);
      if (action === "restore") get("batch-task").querySelector("[data-batch-status]").textContent = "读取失败";
    } finally {
      busy = false;
      render();
    }
  }

  function updateDraft() {
    draft = parse(text.value);
    render();
  }

  text.addEventListener("input", updateDraft);

  input.addEventListener("change", async () => {
    const file = input.files[0];
    input.value = "";
    if (!file) return;
    importFeedback.hidden = false;
    if (!/\.(txt|csv)$/i.test(file.name)) {
      importFeedback.textContent = "请选择 TXT 或 CSV 文件。";
      return;
    }
    importing = true;
    importFeedback.textContent = "正在读取文件…";
    render();
    try {
      const imported = parse(await file.text(), { csv: /\.csv$/i.test(file.name) });
      const existing = new Set(draft.entries.map(({ code }) => code));
      const added = imported.entries.filter(({ code }) => !existing.has(code));
      const urls = added.map(({ code, kind }) => `https://www.instagram.com/${kind === "reel" ? "reel" : "p"}/${code}/`);
      if (urls.length) text.value = [text.value.trimEnd(), ...urls].filter(Boolean).join("\n");
      const details = [`已导入 ${added.length} 条链接`];
      const duplicates = imported.duplicates + imported.entries.length - added.length;
      if (duplicates) details.push(`忽略 ${duplicates} 条重复链接`);
      if (imported.invalid) details.push(`${imported.invalid} 条无法识别`);
      importFeedback.textContent = details.join(" · ");
      updateDraft();
    } catch {
      importFeedback.textContent = "无法读取文件，请选择 UTF-8 编码的 TXT 或 CSV 文件。";
    } finally {
      importing = false;
      render();
    }
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!start.disabled) return run("start", draft.entries, { media: media.value, format: format.value });
  });

  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) controller.dispose();
  });
  run("restore");
})();
