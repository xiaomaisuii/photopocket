globalThis.PhotoPocketOutput = (() => {
  const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));
  const { MAX_ITEMS, downloadFile, downloadSettings, mediaUrl } = PhotoPocketMedia;
  const GROUPS = ["author", "date", "type", "post"];
  const TOKENS = ["author", "date", "time", "downloadTime", "type", "mediaId", "code", "index", "name"];
  const DEFAULT_TEMPLATE = "{author}_{date}_{code}_{index}";
  const PENDING_KEY = "photoPocketPendingOrigins";
  const LAST_LOCAL_KEY = "photoPocketLastLocalPath";
  const MEDIA_CDN = "https://*.cdninstagram.com/*";
  const MEDIA_ACCESS_ERROR = t("outputMediaAccessError", "请在拾图下载设置中授权本次所需的媒体站点，然后重试。");
  const DIRECTORY_ACCESS_ERROR = t("outputDirAccessError", "自选文件夹需要重新授权。请在拾图下载设置中授权文件夹，然后重试。");
  const DB_NAME = "photo-pocket-output";
  const STORE = "preferences";
  const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:\.|$)/i;
  const CODE = /^[a-z0-9_-]{1,64}$/i;
  const USERNAME = /^[a-z0-9_.]{1,30}$/i;
  const encoder = new TextEncoder();

  function validTemplate(value) {
    if (typeof value !== "string" || !value.trim() || value.length > 100) return false;
    const literals = value.replace(/\{([A-Za-z]+)\}/g, (token, name) => TOKENS.includes(name) ? "" : token);
    return !/[{}<>:"/\\|?*\u0000-\u001f\u007f]/.test(literals);
  }

  function normalizeLocalPath(value) {
    if (typeof value !== "string") return "";
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 500 || /[\u0000-\u001f\u007f]/.test(trimmed)) return "";
    if (trimmed === "/" || /^[a-zA-Z]:[\\/]$/.test(trimmed)) return trimmed;
    return trimmed.replace(/[\\/]+$/, "");
  }

  function joinLocalPath(base, folderName, relativePath) {
    const rel = String(relativePath || "").replace(/^[\\/]+/, "");
    const cleanBase = normalizeLocalPath(base);
    if (cleanBase) {
      const sep = cleanBase.includes("\\") && !cleanBase.includes("/") ? "\\" : "/";
      const normalizedRel = rel.replace(/[\\/]/g, sep);
      return normalizedRel ? `${cleanBase}${cleanBase.endsWith(sep) ? "" : sep}${normalizedRel}` : cleanBase;
    }
    const cleanFolder = typeof folderName === "string" ? folderName.trim().replace(/[\\/]+$/, "") : "";
    if (cleanFolder) return rel ? `${cleanFolder}/${rel}` : cleanFolder;
    return rel;
  }

  function normalize(settings) {
    return {
      ...downloadSettings(settings),
      destination: settings?.destination === "directory" ? "directory" : "downloads",
      localPath: normalizeLocalPath(settings?.localPath),
      showSavedPath: settings?.showSavedPath !== false,
      groups: Array.isArray(settings?.groups)
        ? [...new Set(settings.groups.filter((part) => GROUPS.includes(part)))].slice(0, 3) : null,
      ...(settings?.naming === "template" ? { naming: "template" } : {}),
      template: validTemplate(settings?.template) ? settings.template : DEFAULT_TEMPLATE
    };
  }

  function segment(value, maxBytes = 220) {
    let name = value.normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "_")
      .replace(/^[.\s]+|[.\s]+$/g, "");
    if (RESERVED_NAME.test(name)) name = `_${name}`;
    if (encoder.encode(name).length > maxBytes) {
      let safe = "";
      let used = 0;
      for (const character of name) {
        used += encoder.encode(character).length;
        if (used > maxBytes) break;
        safe += character;
      }
      name = safe.replace(/[.\s]+$/, "");
    }
    return name || "file";
  }

  function username(value) {
    return typeof value === "string" && USERNAME.test(value) ? value.toLowerCase().replace(/^\.+|\.+$/g, "") : "";
  }

  function isoDate(date) {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
    const parsed = new Date(`${date}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(date) ? date : "";
  }

  function mediaTime(time) {
    if (typeof time !== "string") return "";
    const timeOfDay = time.match(/^(?:(\d{4}-\d{2}-\d{2})T)?([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/);
    return timeOfDay ? timeOfDay.slice(2).filter(Boolean).join("-") : "";
  }

  function pathFor(item, asset, settings, profile = "", index = 1, downloadedAt = new Date()) {
    if (typeof item?.code !== "string" || !CODE.test(item.code) || typeof asset?.filename !== "string") return null;
    const config = normalize(settings);
    const date = isoDate(item.date) || isoDate(typeof item.time === "string" ? item.time.split("T")[0] : "");
    const author = username(item.author) || username(profile);
    const original = downloadFile(item.code, asset, { ...config, folder: "", profileFolders: false, postFolders: false }, "", index);
    if (!original) return null;
    const dot = original.lastIndexOf(".");
    const rawType = asset.filename.split(".").pop().toLowerCase();
    const type = ["mp4", "webm", "mov", "m4v"].includes(rawType) ? "video" : "photo";
    const directory = config.folder ? config.folder.split("/").map((part) => segment(part)) : [];
    if (config.groups) {
      const values = { author: author || "unknown-author", date: date || "unknown-date", type, post: item.code };
      directory.push(...config.groups.map((group) => segment(values[group])));
    } else {
      // Legacy grouping uses the profile being downloaded, as before.
      const legacyProfile = typeof profile === "string" && USERNAME.test(profile) ? profile.replace(/\.+$/, "") : "";
      if (config.profileFolders && legacyProfile) directory.push(segment(legacyProfile));
      if (config.postFolders) directory.push(segment(item.code));
    }
    let stem = original.slice(0, dot);
    if (config.naming === "template") {
      const validId = typeof item.mediaId === "string" && /^[a-z0-9_-]{1,64}$/i.test(item.mediaId);
      const values = {
        author: author || "unknown-author", date: date || "unknown-date", time: mediaTime(item.time) || "unknown-time",
        downloadTime: downloadedAt.toISOString().slice(0, 19).replace("T", "_").replaceAll(":", "-"),
        type, mediaId: validId ? item.mediaId : item.code, code: item.code,
        index: String(Number.isSafeInteger(index) && index > 0 ? index : 1).padStart(3, "0"), name: stem
      };
      stem = config.template.replace(/\{([A-Za-z]+)\}/g, (_, token) => values[token]);
    }
    return [...directory, `${segment(stem)}${original.slice(dot)}`].join("/");
  }

  function openDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function folderHandle(handle) {
    const db = await openDatabase();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE, handle === undefined ? "readonly" : "readwrite");
        const store = transaction.objectStore(STORE);
        const request = handle === undefined ? store.get("destination") : store.put(handle, "destination");
        transaction.oncomplete = () => resolve(handle === undefined ? request.result ?? null : handle);
        transaction.onabort = () => reject(transaction.error ?? new Error(DIRECTORY_ACCESS_ERROR));
      });
    } finally {
      db.close();
    }
  }

  async function writableFolder() {
    const handle = await folderHandle().catch(() => null);
    if (!handle || await handle.queryPermission({ mode: "readwrite" }).catch(() => "denied") !== "granted") {
      throw new Error(DIRECTORY_ACCESS_ERROR);
    }
    return handle;
  }

  function uniqueName(filename, number) {
    if (!number) return filename;
    const dot = filename.lastIndexOf(".");
    return `${filename.slice(0, dot)} (${number})${filename.slice(dot)}`;
  }

  async function reserve(directory, filename) {
    for (let sequence = 0; sequence < 10000; sequence++) {
      const name = uniqueName(filename, sequence);
      try {
        await directory.getFileHandle(name);
      } catch (error) {
        if (error.name === "TypeMismatchError") continue; // A directory already uses this name.
        if (error.name !== "NotFoundError") throw error;
        const file = await directory.getFileHandle(name, { create: true });
        if ((await file.getFile()).size === 0) return { handle: file, name };
      }
    }
    throw new Error(t("outputTooManyDuplicates", "同名文件过多，请调整文件命名后重试。"));
  }

  async function writeFile(root, path, stream) {
    if (!PhotoPocketArchive.safePath(path)) throw new Error(t("outputInvalidFilePath", "文件路径无效。"));
    return navigator.locks.request("photo-pocket:directory-write", async () => {
      const parts = path.split("/");
      const filename = parts.pop();
      let directory = root;
      for (const part of parts) directory = await directory.getDirectoryHandle(part, { create: true });
      const { handle, name } = await reserve(directory, filename);
      const writable = await handle.createWritable({ mode: "exclusive" });
      await stream.pipeTo(writable);
      return [...parts, name].join("/");
    });
  }

  async function fetchMedia(value, signal) {
    const asset = mediaUrl(value);
    if (!asset) throw new Error(t("outputInvalidMediaLink", "媒体链接无效。请返回 Instagram 刷新后重试。"));
    const options = { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal };
    let response;
    try {
      response = await fetch(asset.href, options);
    } catch {
      throw new Error(t("outputFetchMediaFailed", "读取媒体失败。请检查网络和站点权限，刷新 Instagram 后重试。"));
    }
    const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    const matchingType = !type || type === "application/octet-stream" || type.startsWith(asset.kind === "video" ? "video/" : "image/");
    if (!response.ok || !response.body || !matchingType) {
      await response.body?.cancel().catch(() => {});
      throw new Error(t("outputMediaLinkUnavailable", "Instagram 媒体链接不可用。请刷新帖子后重试。"));
    }
    return response;
  }

  function mediaOrigin(asset) {
    return `${new URL(asset.href).origin}/*`;
  }

  function pendingOrigin(pattern) {
    if (typeof pattern !== "string" || !pattern.endsWith("/*")) return false;
    const asset = mediaUrl(`${pattern.slice(0, -1)}photo.jpg`);
    return Boolean(asset && mediaOrigin(asset) === pattern);
  }

  async function demandMediaAccess(entries) {
    const origins = [...new Set(entries.map(({ asset }) => mediaOrigin(asset)))];
    const missing = (await Promise.all(origins.map(async (origin) =>
      await chrome.permissions.contains({ origins: [origin] }) ? null : origin))).filter(Boolean);
    if (missing.length) {
      await navigator.locks.request("photo-pocket:pending-origins", async () => {
        const { [PENDING_KEY]: stored } = await chrome.storage.session.get(PENDING_KEY);
        const previous = Array.isArray(stored) ? stored.filter(pendingOrigin) : [];
        const pending = [...new Set([...missing, ...previous])].slice(0, MAX_ITEMS);
        await chrome.storage.session.set({ [PENDING_KEY]: pending });
      });
      throw Object.assign(new Error(MEDIA_ACCESS_ERROR), { action: "authorize-media" });
    }
  }

  function download(url, filename) {
    return chrome.downloads.download({ url, filename, conflictAction: "uniquify", saveAs: false });
  }

  let creatingOffscreen;
  async function setupOffscreen() {
    if (!creatingOffscreen) {
      creatingOffscreen = (async () => {
        const url = chrome.runtime.getURL("archive.html");
        const present = chrome.runtime.getContexts
          ? (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [url] })).length
          : (await clients.matchAll()).some((client) => client.url === url);
        if (!present) {
          await chrome.offscreen.createDocument({ url: "archive.html", reasons: ["BLOBS"],
            justification: "Create a temporary ZIP file for the requested media download." });
        }
      })();
    }
    try {
      await creatingOffscreen;
    } finally {
      creatingOffscreen = null;
    }
  }

  function archiveMessage(action, payload) {
    return chrome.runtime.sendMessage({ type: `photo-pocket:archive-${action}`, ...payload });
  }

  async function queueArchive(entries, config, profile, archiveName, result) {
    if (entries.length !== result.queued.length) throw new Error(t("outputExpiredMediaLink", "有媒体链接已失效。请刷新 Instagram 后重新选择并打包。"));
    const local = config.destination === "directory";
    const name = segment(username(profile) ? `@${username(profile)}` : entries[0].code);
    const folderPath = config.folder ? `${config.folder.split("/").map((part) => segment(part)).join("/")}/` : "";
    const now = new Date().toISOString().replace(/[:.]/g, "-");
    const custom = typeof archiveName === "string" ? archiveName.trim().replace(/\.zip$/i, "") : "";
    const path = `${folderPath}${custom ? segment(custom) : `${name}_${now}`}.zip`;
    await setupOffscreen();
    const token = crypto.randomUUID();
    const answer = await archiveMessage("build", { token, local, path, entries: entries.map((entry) => ({
      href: entry.asset.href, path: entry.path.slice(folderPath.length), date: entry.date
    })) });
    if (!answer || answer.error) throw new Error(answer?.error || t("outputZipInterrupted", "ZIP 打包中断，请重试。"));
    if (local && answer.saved === true) {
      result.saved.fill(true);
      result.lastPath = joinLocalPath(config.localPath, answer.folder, answer.path || path);
      return;
    }
    if (local || !answer.url?.startsWith(`blob:${chrome.runtime.getURL("")}`)) {
      throw new Error(t("outputZipCreateFailed", "ZIP 文件创建失败，请重试。"));
    }
    let id;
    let tracked = false;
    const release = (change) => {
      if (change && (change.id !== id || !["complete", "interrupted"].includes(change.state?.current))) return;
      chrome.downloads.onChanged.removeListener(release);
      void archiveMessage("release", { token }).catch(() => {});
    };
    try {
      id = await download(answer.url, path);
      result.queued.fill(true);
      result.ids.fill(id);
      chrome.downloads.onChanged.addListener(release);
      tracked = true;
      const [started] = await chrome.downloads.search({ id }).catch(() => []);
      if (["complete", "interrupted"].includes(started?.state)) release();
    } finally {
      if (!tracked) release();
    }
  }

  async function save(items, { format, profile, settings, archiveName } = {}) {
    const config = normalize(settings);
    const downloadedAt = new Date();
    const result = {
      queued: items.map(() => false),
      ids: items.map(() => null),
      saved: items.map(() => false),
      showSavedPath: config.showSavedPath
    };
    const counts = new Map();
    const entries = [];
    for (const [position, item] of items.entries()) {
      const next = (counts.get(item?.code) ?? 0) + 1;
      counts.set(item?.code, next);
      const index = Number.isSafeInteger(item?.index) && item.index > 0 && item.index <= MAX_ITEMS ? item.index : next;
      const asset = mediaUrl(item?.url);
      const path = pathFor(item, asset, config, profile, index, downloadedAt);
      if (path) entries.push({ position, path, asset, code: item.code, date: isoDate(item.date) });
    }
    if (!entries.length) return { ...result, error: t("outputNoSavableMedia", "没有可保存的 Instagram 媒体。") };
    if (entries.length !== items.length) result.error = t("outputPartialInvalidLinks", "部分媒体链接无效，请刷新 Instagram 后重试。");
    const local = config.destination === "directory";
    const zip = format === "zip";
    const keepAlive = local || zip ? setInterval(() => void chrome.runtime.getPlatformInfo().catch(() => {}), 25000) : null;
    try {
      if (zip && entries.length > PhotoPocketArchive.MAX_ENTRIES) throw new Error(t("outputZipLimitError", "单个 ZIP 最多支持 200 个文件，请分批打包。"));
      if (local || zip) await demandMediaAccess(entries);
      if (zip) {
        await queueArchive(entries, config, profile, archiveName, result);
      } else {
        const root = local ? await writableFolder() : null;
        let lastPath = "";
        for (const { position, asset, path } of entries) {
          try {
            if (local) {
              const response = await fetchMedia(asset.href, AbortSignal.timeout(24000));
              const written = await writeFile(root, path, response.body).catch(async (error) => {
                await response.body.cancel().catch(() => {});
                throw error;
              });
              result.saved[position] = true;
              lastPath = joinLocalPath(config.localPath, root?.name, written || path);
            } else {
              result.ids[position] = await download(asset.href, path);
              result.queued[position] = true;
            }
          } catch (error) {
            result.error ??= local && error.name === "Error" ? error.message
              : local ? t("outputLocalWriteFailed", "保存到文件夹失败。请检查写入权限、可用空间和文件大小，再重试。")
                : t("outputChromeQueueFailed", "部分文件未能加入 Chrome 下载，请重试。");
          }
        }
        if (lastPath) result.lastPath = lastPath;
      }
      if (result.lastPath) {
        void chrome.storage?.session?.set?.({ [LAST_LOCAL_KEY]: result.lastPath })?.catch?.(() => {});
      }
    } catch (error) {
      result.error = error.name === "Error" ? error.message : t("outputSaveFailed", "保存失败，请检查设置后重试。");
      if (error.action === "authorize-media") result.action = error.action;
    } finally {
      if (keepAlive !== null) clearInterval(keepAlive);
    }
    return result;
  }

  return { normalize, pathFor, save, validTemplate, PENDING_KEY, LAST_LOCAL_KEY, MEDIA_CDN, pendingOrigin,
    folderHandle, writableFolder, writeFile, fetchMedia, uniqueName, joinLocalPath };
})();
