globalThis.PhotoPocketBatchControls = (() => {
  const labels = {
    idle: "尚未开始",
    running: "正在处理",
    paused: "已暂停",
    complete: "已处理完毕",
    cancelled: "已取消"
  };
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
      status.textContent = labels[activity];
      if (activity === "running" && state.cooldownUntil) status.textContent = "冷却中";
      if (activity === "complete" && state.totals.queued) status.textContent = "帖子已处理，媒体下载中";
      summary.hidden = activity === "idle";
      progress.max = state.total || 1;
      progress.value = state.cursor;
      position.textContent = `已处理 ${state.cursor} / ${state.total} 条链接`;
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
