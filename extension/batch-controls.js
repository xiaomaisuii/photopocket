globalThis.PhotoPocketBatchControls = (() => {
  const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));
  const labels = () => ({
    idle: t("batchStatusIdle", "尚未开始"),
    running: t("batchStatusRunning", "正在处理"),
    paused: t("batchStatusPaused", "已暂停"),
    complete: t("batchStatusComplete", "已处理完毕"),
    cancelled: t("batchStatusCancelled", "已取消")
  });
  const counters = ["saved", "queued", "failed", "skipped"];
  const actions = ["pause", "resume", "cancel", "retry"];

  function isActive(status) {
    return status === "running" || status === "paused";
  }

  function mount(root, onAction) {
    const get = (name) => root.querySelector(`[data-batch-${name}]`);
    const status = get("status");
    const summary = get("summary");
    const progress = get("progress");
    const media = get("media-progress");
    const mediaPosition = get("media-position");
    const position = get("position");
    const detail = get("detail");
    const totals = counters.map(get);
    const buttons = actions.map(get);
    const folder = get("folder");
    if (onAction && folder?.addEventListener) folder.addEventListener("click", () => onAction("folder"));
    if (onAction) buttons.forEach((button, index) => {
      button.addEventListener("click", () => onAction(actions[index]));
    });

    return (state, busy = false) => {
      const activity = state.status;
      status.textContent = labels()[activity];
      if (activity === "running" && state.cooldownUntil) status.textContent = t("batchStatusCooling", "冷却中");
      if (activity === "complete" && state.totals.queued) status.textContent = t("batchStatusPostsDoneDownloading", "帖子已处理，媒体下载中");
      summary.hidden = activity === "idle";
      progress.max = state.total || 1;
      progress.value = state.cursor;
      position.textContent = t("batchLinksProgress", "已处理 $1 / $2 条链接", [state.cursor, state.total]);
      const saved = PhotoPocketDownloadProgress.renderBatch(media, mediaPosition, state.totals);
      if (folder) folder.hidden = !saved;
      detail.textContent = state.detail || "";
      detail.hidden = !state.detail;
      totals.forEach((element, index) => {
        element.textContent = String(state.totals[counters[index]] || 0);
      });
      const visible = [activity === "running", activity === "paused", isActive(activity),
        activity === "complete" && state.failures > 0];
      buttons.forEach((button, index) => {
        button.hidden = !visible[index];
        button.disabled = busy;
      });
    };
  }

  return { isActive, mount };
})();
