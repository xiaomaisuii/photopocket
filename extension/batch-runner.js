globalThis.PhotoPocketBatch = (() => {
  const send = (type, payload = {}) => chrome.runtime.sendMessage({ type: `photo-pocket:${type}`, ...payload });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function createController({ key, onState, readEntry }) {
    const nonce = crypto.randomUUID();
    const pageUrl = globalThis.location?.href;
    let current;
    let work;
    let wanted = false;
    let disposed = false;
    let reading;
    let pollTimer;
    let pollCount = 0;

    function publish(view) {
      if (!view || disposed) return;
      current = view;
      onState(view);
      clearTimeout(pollTimer);
      if (!work && (view.totals.queued || (view.status === "running" && pollCount++ < 40))) {
        pollTimer = setTimeout(() => status().catch(() => {}), 1300);
      }
    }

    async function command(action, args = {}) {
      const result = await send("batch", { key, nonce, pageUrl, action, ...args });
      if (!result?.view) throw new Error(result?.error || "无法读取批量任务，请刷新页面后重试。");
      publish(result.view);
      return result;
    }

    async function status() {
      return (await command("status")).view;
    }

    async function process() {
      let consecutiveUnavailable = 0;
      while (wanted) {
        const { entry } = await command("next");
        if (!wanted || !entry) break;
        reading = new AbortController();
        const frame = await readEntry(entry, reading.signal);
        reading = undefined;
        if (!wanted) break;
        const result = await command("record", { report: { ...frame, ...entry } });
        if (!result.accepted || result.view.status !== "running") break;

        consecutiveUnavailable = frame.incomplete && !frame.photos.length ? consecutiveUnavailable + 1 : 0;
        if (consecutiveUnavailable >= 3) {
          throw new Error("连续 3 条帖子无法读取，已暂停。请确认 Instagram 页面可以正常访问。");
        }
        await wait(650);
      }
    }

    function launch() {
      wanted = true;
      clearTimeout(pollTimer);
      work = process().catch(async (error) => {
        if (!wanted || disposed) return;
        await command("yield", { detail: error.message }).catch(() => {});
      }).finally(async () => {
        wanted = false;
        work = undefined;
        pollCount = 0;
        if (!disposed) await status().catch(() => {});
      });
    }

    async function begin(action, payload) {
      if (work && wanted) return current;
      if (work) await work;
      if (disposed) return current;
      pollCount = 0;
      const result = await command(action, payload);
      if (result.error) throw new Error(result.error);
      if (result.accepted) launch();
      return result.view;
    }

    async function interrupt(action) {
      wanted = false;
      reading?.abort();
      const result = await command(action);
      return result.view;
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(pollTimer);
      if (wanted) {
        wanted = false;
        send("batch", { key, nonce, pageUrl, action: "yield" }).catch(() => {});
      }
      reading?.abort();
    }

    return {
      restore: status,
      start: (entries, options) => begin("start", { entries, options }),
      resume: () => begin("claim"),
      pause: () => interrupt("pause"),
      cancel: () => interrupt("cancel"),
      retry: () => begin("retry"),
      dispose
    };
  }

  return { MAX_ENTRIES: 1000, createController };
})();
