globalThis.PhotoPocketReveal = (() => {
  const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));
  const MEDIA_URL = "^https://[^/]+\\.(?:cdninstagram\\.com|fbcdn\\.net)/";

  function own({ id, byExtensionId, state, exists }) {
    return Number.isSafeInteger(id) && byExtensionId === chrome.runtime.id && state === "complete" && exists !== false;
  }

  function newest(items) {
    return items.filter(own).sort((a, b) => String(b.endTime || "").localeCompare(String(a.endTime || "")))[0];
  }

  // The newest finished file among `ids`, else the newest file PhotoPocket saved through Chrome.
  async function latest(ids = []) {
    const unique = [...new Set(ids.filter((id) => Number.isSafeInteger(id) && id >= 0))].slice(-500);
    if (unique.length) {
      const found = newest((await Promise.all(unique.map((id) => chrome.downloads.search({ id }).catch(() => [])))).flat());
      if (found) return found;
    }
    const archiveUrl = `^blob:${chrome.runtime.getURL("")}`;
    return newest(await chrome.downloads.search({
      state: "complete", exists: true, orderBy: ["-endTime"], limit: 100, urlRegex: `${MEDIA_URL}|${archiveUrl}`
    }).catch(() => []));
  }

  function folderOf(path = "") {
    return String(path).replace(/[\\/][^\\/]*$/, "");
  }

  async function reveal(ids = []) {
    const { downloadSettings } = await chrome.storage.local.get("downloadSettings").catch(() => ({}));
    if (downloadSettings?.destination === "directory") {
      const { photoPocketLastLocalPath } = (await chrome.storage?.session?.get?.("photoPocketLastLocalPath")?.catch?.(() => ({}))) || {};
      const handle = await globalThis.PhotoPocketOutput?.folderHandle?.().catch(() => null);
      const baseFolder = downloadSettings?.localPath || handle?.name || "";
      const lastPath = typeof photoPocketLastLocalPath === "string" ? photoPocketLastLocalPath : "";
      return { ok: true, action: "directory", folder: baseFolder, path: lastPath || baseFolder };
    }
    const item = await latest(ids);
    if (item) {
      try {
        await chrome.downloads.show(item.id);
        if (chrome.runtime?.lastError) throw new Error(chrome.runtime.lastError.message);
        return { ok: true, action: "show", folder: folderOf(item.filename), path: item.filename || "" };
      } catch {
        await chrome.downloads.showDefaultFolder();
        return { ok: true, action: "default", folder: "", path: "" };
      }
    }
    await chrome.downloads.showDefaultFolder();
    return { ok: true, action: "default", folder: "", path: "" };
  }

  function history() {
    return chrome.tabs.create({ url: "chrome://downloads/" }).then(() => ({ ok: true }));
  }

  // Short, readable description of where files went, for status text.
  function describe(result) {
    if (!result?.ok) return t("revealFailed", "无法打开下载文件夹，可点「下载记录」查看。");
    if (result.action === "directory") {
      if (result.path) {
        return t("revealDirLastPath", "最后保存：$1（自选文件夹无法由浏览器直接唤起访达，可复制路径在访达按 ⌘⇧G 打开）", [result.path]);
      }
      if (result.folder) {
        return t("revealDirNamed", "文件已写入自选文件夹「$1」，Chrome 无法直接打开它，请在访达或资源管理器中打开。", [result.folder]);
      }
      return t("revealDirGeneric", "文件已写入授权的本地文件夹，Chrome 无法直接打开它，请在访达或资源管理器中打开。");
    }
    if (result.action === "default") return t("revealOpenedDefault", "已打开 Chrome 默认下载文件夹。");
    return result.folder ? t("revealOpenedFolder", "已打开文件夹：$1", [result.folder]) : t("revealRequestedOpen", "已请求系统打开下载文件夹。");
  }

  return { reveal, history, describe, folderOf, latest };
})();
