globalThis.PhotoPocketDownloadProgress = (() => {
  const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));
  function summarize(total, result, transfers) {
    let saved = 0;
    let failed = 0;
    let active = 0;
    let fraction = 0;
    let sizeUnknown = false;
    let lastPath = "";
    for (let index = 0; index < total; index++) {
      const item = transfers[result.ids?.[index]];
      if (item?.filename) lastPath = item.filename;
      if (result.saved?.[index] || item?.state === "complete") saved++;
      else if (item?.state === "interrupted" || (!item && !result.queued?.[index])) failed++;
      else {
        active++;
        if (item?.totalBytes > 0) fraction += Math.min(0.99, item.bytesReceived / item.totalBytes);
        else sizeUnknown = true;
      }
    }
    if (!lastPath && typeof result.lastPath === "string") lastPath = result.lastPath;
    return { saved, failed, active, value: sizeUnknown ? null : saved + fraction, lastPath };
  }

  function parentDir(filePath) {
    return globalThis.PhotoPocketReveal
      ? PhotoPocketReveal.folderOf(filePath)
      : String(filePath || "").replace(/[\\/][^\\/]*$/, "");
  }

  function isAbsolutePath(value) {
    return /^(?:\/|[a-zA-Z]:[\\/]|\\\\)/.test(String(value || ""));
  }

  async function copyText(text) {
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch { /* fall through to textarea fallback */ }
    try {
      const input = document.createElement("textarea");
      input.value = text;
      input.setAttribute("readonly", "");
      input.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0;";
      document.body.append(input);
      input.select();
      const ok = document.execCommand("copy");
      input.remove();
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  function renderBatch(bar, label, { saved = 0, queued = 0, failed = 0, staged = 0 }) {
    const total = saved + queued + failed + staged;
    bar.hidden = label.hidden = total === 0;
    bar.max = total || 1;
    bar.value = saved;
    label.textContent = t("batchMediaProgress", "媒体已保存 $1 / $2 项已发现", [saved, total])
      + (staged ? ` · ${t("batchMediaStaged", "$1 项待打包", [staged])}` : "");
    return saved;
  }

  function start(phase, host, { folder = !host } = {}) {
    const row = document.createElement("div");
    row.className = "photopocket-download-progress";
    const label = document.createElement("p");
    label.setAttribute("role", "status");
    const bar = document.createElement("progress");
    bar.setAttribute("aria-label", t("progressAriaLabel", "拾图下载进度"));
    row.append(label, bar);
    if (!host) {
      host = document.querySelector(".photopocket-transfer-panel");
      if (!host) {
        host = document.createElement("aside");
        host.className = "photopocket-transfer-panel";
        host.setAttribute("aria-label", t("transferPanelAriaLabel", "拾图下载"));
        document.body.append(host);
      }
    }
    host.append(row);
    label.textContent = phase;
    let timer;
    const close = () => { clearTimeout(timer); row.remove(); };
    const schedule = (ms) => { clearTimeout(timer); timer = setTimeout(close, ms); };
    const action = (text, className, run) => {
      const node = document.createElement("button");
      node.type = "button";
      node.className = className;
      node.textContent = text;
      node.addEventListener("click", async (event) => {
        if (!event.isTrusted || node.disabled) return;
        event.preventDefault();
        event.stopPropagation();
        node.disabled = true;
        try { await run(); } finally { node.disabled = false; }
      });
      return node;
    };

    function finish(message, hideBar = true, revealIds = null, lastPath = "") {
      label.textContent = message;
      bar.hidden = hideBar;
      if (row.classList.contains("is-done")) return;
      if (lastPath && !row.querySelector(".photopocket-progress-path")) {
        const pathLine = document.createElement("p");
        pathLine.className = "photopocket-progress-path";
        pathLine.textContent = t("progressLastSaved", "最后保存：$1", [lastPath]);
        row.append(pathLine);
      }
      if (folder && (revealIds || lastPath)) {
        row.classList.add("is-done");
        for (const type of ["mousedown", "pointerdown", "click"]) {
          row.addEventListener(type, (event) => event.stopPropagation());
        }
        const actions = document.createElement("div");
        actions.className = "photopocket-progress-row-actions";
        const note = document.createElement("p");
        note.className = "photopocket-progress-note";
        note.hidden = true;
        const say = (text) => { note.textContent = text; note.hidden = !text; };
        const copyButton = (buttonText, className, target, okMessage) => {
          const btn = action(buttonText, className, async () => {
            const copied = await copyText(target);
            if (copied) {
              btn.textContent = t("actionCopied", "已复制");
              say(okMessage);
              setTimeout(() => { if (btn.isConnected) btn.textContent = buttonText; }, 2000);
            } else {
              say(t("copyFailed", "无法自动复制，请长按或手动选中上方路径复制。"));
            }
          });
          return btn;
        };
        if (Array.isArray(revealIds) && revealIds.length > 0) {
          actions.append(
            action(t("actionShowInFolder", "在文件夹中显示"), "photopocket-progress-folder", async () => {
              say(t("statusOpening", "正在打开…"));
              const shown = await chrome.runtime.sendMessage({ type: "photo-pocket:show-downloads", ids: revealIds })
                .catch(() => null);
              say(globalThis.PhotoPocketReveal ? PhotoPocketReveal.describe(shown) : t("revealFailed", "无法打开下载文件夹，可点「下载记录」查看。"));
            })
          );
          if (lastPath) {
            actions.append(copyButton(t("actionCopyPath", "复制路径"), "photopocket-progress-copy", lastPath, t("copiedFilePath", "已复制文件路径。")));
          }
          actions.append(
            action(t("actionDownloadHistory", "下载记录"), "photopocket-progress-history", async () => {
              const opened = await chrome.runtime.sendMessage({ type: "photo-pocket:download-history" }).catch(() => null);
              if (!opened?.ok) say(t("openHistoryFailed", "无法打开下载记录，请在地址栏输入 chrome://downloads。"));
            }),
            action(t("actionClose", "关闭"), "photopocket-progress-dismiss", close)
          );
        } else {
          if (lastPath) {
            const absolute = isAbsolutePath(lastPath);
            actions.append(
              copyButton(
                t("actionCopyPath", "复制路径"),
                "photopocket-progress-folder",
                lastPath,
                absolute
                  ? t("copiedAbsolutePath", "已复制绝对路径，可在访达按 ⌘⇧G 粘贴打开。")
                  : t("copiedRelativePath", "已复制相对路径。点「设置绝对路径」填写一次后可显示完整路径。")
              )
            );
            const dir = absolute ? parentDir(lastPath) : "";
            if (dir) {
              actions.append(copyButton(t("actionCopyDir", "复制目录"), "photopocket-progress-copy-dir", dir, t("copiedDirPath", "已复制目录路径，可在访达按 ⌘⇧G 粘贴打开。")));
            } else {
              actions.append(
                action(t("actionSetAbsolutePath", "设置绝对路径"), "photopocket-progress-settings", async () => {
                  const opened = await chrome.runtime.sendMessage({ type: "photo-pocket:save-settings" }).catch(() => null);
                  if (!opened?.ok) say(t("openSettingsFailed", "无法打开设置页，请点浏览器工具栏拾图图标 → 下载设置。"));
                })
              );
            }
          } else {
            actions.append(
              action(t("actionSetAbsolutePath", "设置绝对路径"), "photopocket-progress-folder", async () => {
                const opened = await chrome.runtime.sendMessage({ type: "photo-pocket:save-settings" }).catch(() => null);
                if (!opened?.ok) say(t("openSettingsFailed", "无法打开设置页，请点浏览器工具栏拾图图标 → 下载设置。"));
              })
            );
          }
          actions.append(action(t("actionClose", "关闭"), "photopocket-progress-dismiss", close));
        }
        row.append(note, actions);
        row.addEventListener("mouseenter", () => clearTimeout(timer));
        row.addEventListener("mouseleave", () => schedule(8000));
        schedule(20000);
        return;
      }
      schedule(9000);
    }

    async function track(result, total, note = "") {
      if (!result || result.action === "authorize-media") {
        finish(result?.error || t("downloadNoResponse", "下载后台未响应，请重试。"));
        return;
      }
      const ids = [...new Set((result.ids || []).filter(Number.isInteger))];
      const suffix = note ? ` · ${note}` : "";
      const show = (transfers) => {
        const { saved, failed, active, value, lastPath } = summarize(total, result, transfers);
        const detail = t("progressSavedSummary", "已保存 $1/$2 项", [saved, total])
          + (active ? ` · ${t("progressActiveCount", "$1 项下载中", [active])}` : "")
          + (failed ? ` · ${t("statusFailedCount", "$1 项失败", [failed])}` : "")
          + suffix;
        if (value === null) bar.removeAttribute("value");
        else bar.value = value;
        if (active) {
          if (label.textContent !== detail) label.textContent = detail;
        } else {
          const showPath = result.showSavedPath !== false;
          const revealIds = saved && (ids.length || showPath) ? ids : null;
          const visiblePath = saved && showPath ? lastPath : "";
          finish(result.error ? `${detail}${t("sentenceEnd", "。")} ${result.error}` : detail, false, revealIds, visiblePath);
        }
        return active > 0;
      };

      bar.max = total || 1;
      if (!ids.length) {
        if (show({})) finish(`${t("progressSubmittedViewHistory", "已提交下载，可在 Chrome 下载记录查看。")}${suffix}`);
        return;
      }
      show({});
      let failures = 0;
      while (row.isConnected) {
        try {
          const transfers = await chrome.runtime.sendMessage({ type: "photo-pocket:download-progress", ids });
          if (!transfers) throw new Error("No download status");
          if (!show(transfers)) return;
          failures = 0;
        } catch {
          if (++failures >= 3) {
            finish(`${t("progressReadInterrupted", "进度读取中断，可在 Chrome 下载记录查看。")}${suffix}`);
            return;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 800));
      }
    }

    return { track, finish, prepare: (phase) => { label.textContent = phase; } };
  }

  return { start, summarize, renderBatch };
})();
