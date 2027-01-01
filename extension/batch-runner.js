globalThis.PhotoPocketBatch = (() => {
  const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));
  const send = (type, payload = {}) => chrome.runtime.sendMessage({ type: `photo-pocket:${type}`, ...payload });
  function wait(ms, signal) {
    return new Promise((resolve) => {
      function finish() {
        clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        resolve();
      }
      if (signal?.aborted) {
        resolve();
        return;
      }
      const timer = setTimeout(finish, ms);
      signal?.addEventListener("abort", finish, { once: true });
    });
  }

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
      if (!result?.view) throw new Error(result?.error || t("batchReadError", "无法读取批量任务，请刷新页面后重试。"));
      publish(result.view);
      return result;
    }

    async function status() {
      return (await command("status")).view;
    }

    async function waitForCooldown(until) {
      reading = new AbortController();
      try {
        while (wanted && until > Date.now()) {
          await wait(Math.min(until - Date.now(), 15000), reading.signal);
          if (wanted && until > Date.now() && !(await command("renew")).accepted) return false;
        }
        return wanted;
      } finally {
        reading = undefined;
      }
    }

    async function process() {
      while (wanted) {
        const { entry, view } = await command("next");
        if (!wanted || view.status !== "running") break;
        if (view.cooldownUntil) {
          if (!await waitForCooldown(view.cooldownUntil)) break;
          continue;
        }
        if (!entry) break;
        reading = new AbortController();
        let frame;
        try {
          frame = await readEntry(entry, reading.signal);
        } catch (error) {
          if (!wanted) break;
          if (error?.name !== "InstagramRateLimit") throw error;
          const result = await command("rate-limit", { retryAt: error.retryAt });
          if (!result.accepted || result.view.status !== "running") break;
          continue;
        } finally {
          reading = undefined;
        }
        if (!wanted) break;
        const result = await command("record", { report: { ...frame, ...entry } });
        if (!result.accepted || result.view.status !== "running") break;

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
      if (work && wanted && current?.status === "running") return current;
      if (work) await work;
      if (disposed || (work && wanted)) return current;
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
