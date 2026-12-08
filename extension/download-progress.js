globalThis.PhotoPocketDownloadProgress = (() => {
  function summarize(total, result, transfers) {
    let saved = 0;
    let failed = 0;
    let active = 0;
    let fraction = 0;
    let sizeUnknown = false;
    for (let index = 0; index < total; index++) {
      const item = transfers[result.ids?.[index]];
      if (result.saved?.[index] || item?.state === "complete") saved++;
      else if (item?.state === "interrupted" || (!item && !result.queued?.[index])) failed++;
      else {
        active++;
        if (item?.totalBytes > 0) fraction += Math.min(0.99, item.bytesReceived / item.totalBytes);
        else sizeUnknown = true;
      }
    }
    return { saved, failed, active, value: sizeUnknown ? null : saved + fraction };
  }

  function renderBatch(bar, label, { saved = 0, queued = 0, failed = 0, staged = 0 }) {
    const total = saved + queued + failed + staged;
    bar.hidden = label.hidden = total === 0;
    bar.max = total || 1;
    bar.value = saved;
    label.textContent = `媒体已保存 ${saved} / ${total} 项已发现${staged ? ` · ${staged} 项待打包` : ""}`;
  }

  function start(phase, host) {
    const row = document.createElement("div");
    row.className = "photopocket-download-progress";
    const label = document.createElement("p");
    label.setAttribute("role", "status");
    const bar = document.createElement("progress");
    bar.setAttribute("aria-label", "拾图下载进度");
    row.append(label, bar);
    if (!host) {
      host = document.querySelector(".photopocket-transfer-panel");
      if (!host) {
        host = document.createElement("aside");
        host.className = "photopocket-transfer-panel";
        host.setAttribute("aria-label", "拾图下载");
        document.body.append(host);
      }
    }
    host.append(row);
    label.textContent = phase;

    function finish(message, hideBar = true) {
      label.textContent = message;
      bar.hidden = hideBar;
      setTimeout(() => row.remove(), 9000);
    }

    async function track(result, total, note = "") {
      if (!result || result.action === "authorize-media") {
        finish(result?.error || "下载后台未响应，请重试。");
        return;
      }
      const ids = [...new Set((result.ids || []).filter(Number.isInteger))];
      const suffix = note ? ` · ${note}` : "";
      const show = (transfers) => {
        const { saved, failed, active, value } = summarize(total, result, transfers);
        const detail = `已保存 ${saved}/${total} 项${active ? ` · ${active} 项下载中` : ""}${failed ? ` · ${failed} 项失败` : ""}${suffix}`;
        if (value === null) bar.removeAttribute("value");
        else bar.value = value;
        if (active) {
          if (label.textContent !== detail) label.textContent = detail;
        } else finish(result.error ? `${detail}。 ${result.error}` : detail, false);
        return active > 0;
      };

      bar.max = total || 1;
      if (!ids.length) {
        if (show({})) finish(`已提交下载，可在 Chrome 下载记录查看。${suffix}`);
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
            finish(`进度读取中断，可在 Chrome 下载记录查看。${suffix}`);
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
