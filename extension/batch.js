(() => {
  const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));
  globalThis.PhotoPocketI18n?.apply();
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
    restore: t("batchErrRestore", "无法读取上次任务，请重新打开此页。"),
    start: t("batchErrStart", "无法启动任务，请重试。"),
    pause: t("batchErrPause", "无法暂停任务，请重试。"),
    resume: t("batchErrResume", "无法继续任务，请重试。"),
    retry: t("batchErrRetry", "无法重试失败项，请重试。"),
    cancel: t("batchErrCancel", "无法取消任务，请重试。")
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
    const details = [active && !size
      ? t("batchSubmittedLinksCount", "本次任务已提交 $1 条链接", [state.total])
      : t("batchValidLinksCount", "$1 条有效链接", [size])];
    if (draft.duplicates) details.push(t("batchDuplicateLinksCount", "$1 条重复", [draft.duplicates]));
    if (draft.invalid) details.push(t("batchInvalidLinksCount", "$1 条无法识别", [draft.invalid]));
    if (size > MAX_ENTRIES) details.push(t("batchMaxLinksError", "每个任务最多 $1 条", [MAX_ENTRIES]));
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
      showError(t("revealFailed", "无法打开下载文件夹，可点「下载记录」查看。"));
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
      if (action === "restore") get("batch-task").querySelector("[data-batch-status]").textContent = t("batchReadFailed", "读取失败");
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
      importFeedback.textContent = t("batchImportWrongType", "请选择 TXT 或 CSV 文件。");
      return;
    }
    importing = true;
    importFeedback.textContent = t("batchImportReading", "正在读取文件…");
    render();
    try {
      const imported = parse(await file.text(), { csv: /\.csv$/i.test(file.name) });
      const existing = new Set(draft.entries.map(({ code }) => code));
      const added = imported.entries.filter(({ code }) => !existing.has(code));
      const urls = added.map(({ code, kind }) => `https://www.instagram.com/${kind === "reel" ? "reel" : "p"}/${code}/`);
      if (urls.length) text.value = [text.value.trimEnd(), ...urls].filter(Boolean).join("\n");
      const details = [t("batchImportAdded", "已导入 $1 条链接", [added.length])];
      const duplicates = imported.duplicates + imported.entries.length - added.length;
      if (duplicates) details.push(t("batchImportIgnoredDup", "忽略 $1 条重复链接", [duplicates]));
      if (imported.invalid) details.push(t("batchInvalidLinksCount", "$1 条无法识别", [imported.invalid]));
      importFeedback.textContent = details.join(" · ");
      updateDraft();
    } catch {
      importFeedback.textContent = t("batchImportReadError", "无法读取文件，请选择 UTF-8 编码的 TXT 或 CSV 文件。");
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
