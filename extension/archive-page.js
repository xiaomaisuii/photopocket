const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));
globalThis.PhotoPocketI18n?.apply();
const { create, safePath, MAX_BYTES, MAX_ENTRIES } = PhotoPocketArchive;
const { fetchMedia, uniqueName, writableFolder, writeFile } = PhotoPocketOutput;
const zipSizeError = () => t("zipMaxBytesError", "单个 ZIP 的媒体总大小最多为 128 MiB，请分批打包。");
let building = false;
let active = null;

function release(token) {
  if (token !== active?.token) return;
  URL.revokeObjectURL(active.url);
  clearTimeout(active.timer);
  active = null;
}

async function readBlob(response, remaining) {
  const reader = response.body.getReader();
  let size = 0;
  const parts = [];
  try {
    if (Number(response.headers.get("content-length")) > remaining) throw new Error(zipSizeError());
    while (true) {
      const { done, value } = await reader.read();
      if (done) return new Blob(parts);
      size += value.byteLength;
      if (size > remaining) throw new Error(zipSizeError());
      parts.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function build({ entries, token, local, path }) {
  if (building || active) throw new Error(t("zipBusyError", "已有 ZIP 正在生成或下载，请稍后重试。"));
  if (!Array.isArray(entries) || !entries.length || entries.length > MAX_ENTRIES
      || !entries.every((entry) => safePath(entry?.path)) || !safePath(path)) {
    throw new Error(t("zipInvalidListError", "ZIP 文件列表无效，请重新选择媒体。"));
  }
  building = true;
  try {
    const directory = local ? await writableFolder() : null;
    const deadline = AbortSignal.timeout(240000);
    const names = new Set();
    const files = [];
    let remaining = MAX_BYTES;
    for (const entry of entries) {
      if (deadline.aborted) throw new Error(t("zipTimeoutError", "打包超时，请减少文件数量后重试。"));
      const signal = AbortSignal.any([deadline, AbortSignal.timeout(30000)]);
      const response = await fetchMedia(entry.href, signal);
      const data = await readBlob(response, remaining);
      remaining -= data.size;
      let name = entry.path;
      let number = 0;
      while (names.has(name.normalize("NFC").toLowerCase())) name = uniqueName(entry.path, ++number);
      names.add(name.normalize("NFC").toLowerCase());
      files.push({ path: name, data, date: entry.date });
    }
    if (deadline.aborted) throw new Error(t("zipTimeoutError", "打包超时，请减少文件数量后重试。"));
    const archive = await create(files);
    if (directory) {
      const written = await writeFile(directory, path, archive.stream());
      return { saved: true, path: written, folder: directory.name || "" };
    }
    const url = URL.createObjectURL(archive);
    active = { token, url, timer: setTimeout(() => release(token), 900000) };
    return { url };
  } finally {
    building = false;
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.tab
      || (sender.url && sender.url !== chrome.runtime.getURL("background.js"))) return;
  if (message?.type === "photo-pocket:archive-build") {
    build(message).then(respond, (error) => {
      respond({ error: error.name === "TimeoutError" ? t("zipReadTimeoutError", "读取媒体超时，请减少文件数量后重试。")
        : error.name === "Error" ? error.message : t("zipSaveFailedError", "ZIP 保存失败，请检查下载设置后重试。") });
    });
    return true;
  }
  if (message?.type === "photo-pocket:archive-release") release(message.token);
});
