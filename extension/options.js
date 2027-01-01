const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));
globalThis.PhotoPocketI18n?.apply();
const { downloadFolder } = PhotoPocketMedia;
const { folderHandle, normalize, pathFor, validTemplate, PENDING_KEY, MEDIA_CDN, pendingOrigin } = PhotoPocketOutput;
const form = document.getElementById("preferences");
const fields = document.getElementById("fields");
const destination = document.getElementById("destination");
const folderInput = document.getElementById("folder");
const layoutInput = document.getElementById("layout");
const groupContainer = document.getElementById("groups");
const namingInput = document.getElementById("naming");
const templateInput = document.getElementById("template");
const example = document.getElementById("example");
const feedback = document.getElementById("feedback");
const localStatus = document.getElementById("local-status");
const grantDirectory = document.getElementById("grant-directory");
const browseDirectory = document.getElementById("browse-directory");
const localPathInput = document.getElementById("local-path");
const showSavedPathInput = document.getElementById("show-saved-path");
const mediaPending = document.getElementById("media-pending");
const grantMedia = document.getElementById("grant-media");
const grantCdn = document.getElementById("grant-cdn");
const mediaCheck = document.getElementById("media-check");
const mediaFeedback = document.getElementById("media-feedback");
const sample = { code: "AbC12", author: "photographer", date: "2025-03-12", time: "15:30:00", mediaId: "734" };
const samplePhoto = { filename: "photo.jpg", kind: "photo" };
const GROUP_LABELS = {
  "": t("optionsGroupNone", "不分组"),
  author: t("optionsGroupAuthor", "作者"),
  date: t("optionsGroupDate", "发布日期"),
  type: t("optionsGroupType", "媒体类型"),
  post: t("optionsGroupPost", "帖子")
};
let selectedFolder = null;
let pendingOrigins = [];
let mediaRefresh = 0;

const groups = Array.from({ length: 3 }, (_, index) => {
  const label = document.createElement("label");
  label.textContent = t("optionsGroupLayer", "第 $1 层", [index + 1]);
  const select = document.createElement("select");
  for (const [value, name] of Object.entries(GROUP_LABELS)) select.add(new Option(name, value));
  label.append(select);
  groupContainer.append(label);
  return select;
});

function readForm() {
  return {
    destination: destination.value,
    localPath: localPathInput.value.trim(),
    showSavedPath: showSavedPathInput.checked,
    folder: downloadFolder(folderInput.value),
    naming: namingInput.value,
    template: templateInput.value.trim(),
    groups: layoutInput.value === "custom" ? groups.map((group) => group.value).filter(Boolean) : null,
    profileFolders: layoutInput.value === "profile",
    postFolders: layoutInput.value === "profile" || layoutInput.value === "post"
  };
}

function updateExample() {
  const settings = readForm();
  const local = settings.destination === "directory";
  const custom = settings.naming === "template";
  document.getElementById("local-controls").hidden = !local;
  document.getElementById("chrome-downloads").hidden = local;
  document.getElementById("group-controls").hidden = settings.groups === null;
  document.getElementById("template-controls").hidden = !custom;
  for (const group of groups) {
    const otherGroups = groups.filter((item) => item !== group).map((item) => item.value);
    for (const option of group.options) option.disabled = Boolean(option.value && otherGroups.includes(option.value));
  }
  if (settings.folder === null) example.textContent = t("optionsInvalidRelativePath", "请输入有效的相对路径");
  else if (custom && !validTemplate(settings.template)) example.textContent = t("optionsInvalidTemplate", "请输入有效的命名模板");
  else {
    const cleanLocal = settings.localPath ? settings.localPath.replace(/[\\/]+$/, "") : "";
    const prefix = local ? (cleanLocal ? `${cleanLocal}/` : selectedFolder ? `${selectedFolder.name}/` : "") : "";
    example.textContent = `${prefix}${pathFor(sample, samplePhoto, settings, "photographer", 2)}`;
  }
  return settings;
}

async function updateFolderStatus() {
  const handle = selectedFolder;
  const permission = handle ? await handle.queryPermission({ mode: "readwrite" }).catch(() => "denied") : "denied";
  if (handle !== selectedFolder) return;
  localStatus.textContent = !handle
    ? t("optionsLocalNone", "尚未选择文件夹。")
    : permission === "granted"
      ? t("optionsLocalGranted", "已授权写入 $1。", [handle.name])
      : t("optionsLocalNeedsGrant", "$1 需要重新授权。", [handle.name]);
  grantDirectory.hidden = !handle || permission === "granted";
  browseDirectory.hidden = !handle || typeof window.showOpenFilePicker !== "function";
  updateExample();
}

async function refreshMediaAccess() {
  const refresh = ++mediaRefresh;
  const { [PENDING_KEY]: pending } = await chrome.storage.session.get(PENDING_KEY);
  const valid = Array.isArray(pending) ? pending.filter(pendingOrigin) : [];
  const [cdnGranted, ...missing] = await Promise.all([
    chrome.permissions.contains({ origins: [MEDIA_CDN] }),
    ...valid.map(async (origin) => await chrome.permissions.contains({ origins: [origin] }) ? null : origin)
  ]);
  const outstanding = missing.filter(Boolean);
  if (refresh !== mediaRefresh) return outstanding.length;
  pendingOrigins = outstanding;
  grantCdn.hidden = cdnGranted;
  mediaPending.hidden = !pendingOrigins.length;
  document.getElementById("media-hosts").textContent = pendingOrigins.map((origin) => new URL(origin).hostname).join(t("listSeparator", "、"));
  mediaCheck.textContent = pendingOrigins.length
    ? t("optionsMediaPendingCount", "本次仍有 $1 个媒体站点待授权。", [pendingOrigins.length])
    : valid.length ? t("optionsMediaAllGranted", "本次所需的媒体站点均已授权。") : cdnGranted ? t("optionsMediaCdnGranted", "cdninstagram.com 媒体站点已授权。") : "";
  return pendingOrigins.length;
}

form.addEventListener("input", () => {
  folderInput.setCustomValidity("");
  templateInput.setCustomValidity("");
  feedback.textContent = "";
  updateExample();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const settings = updateExample();
  if (settings.folder === null) {
    folderInput.setCustomValidity(t("optionsFolderValidity", "请输入相对于保存位置的目录名，不能使用绝对路径或 ..。"));
    folderInput.reportValidity();
    return;
  }
  if (settings.naming === "template" && !validTemplate(settings.template)) {
    templateInput.setCustomValidity(t("optionsTemplateValidity", "请检查模板中的占位符，文件名不能包含斜线等路径字符。"));
    templateInput.reportValidity();
    return;
  }
  if (settings.destination === "directory" && !selectedFolder) {
    feedback.textContent = t("optionsChooseDirFirst", "请先选择文件夹。");
    return;
  }
  fields.disabled = true;
  try {
    await chrome.storage.local.set({ downloadSettings: normalize(settings) });
    localPathInput.value = normalize(settings).localPath;
    folderInput.value = settings.folder;
    feedback.textContent = t("optionsSaved", "设置已保存。");
  } catch {
    feedback.textContent = t("optionsSaveFailed", "设置保存失败，请重试。");
  } finally {
    fields.disabled = false;
  }
});

document.getElementById("chrome-downloads").addEventListener("click", () => {
  chrome.tabs.create({ url: "chrome://settings/downloads" });
});

document.getElementById("choose-directory").addEventListener("click", async () => {
  if (typeof window.showDirectoryPicker !== "function") {
    localStatus.textContent = t("optionsDirPickerUnsupported", "当前浏览器不支持选择文件夹，请使用 Chrome 下载位置。");
    return;
  }
  try {
    const handle = await window.showDirectoryPicker({ mode: "readwrite", id: "photo-pocket-downloads" });
    selectedFolder = await folderHandle(handle);
    await updateFolderStatus();
  } catch (error) {
    if (error.name !== "AbortError") localStatus.textContent = t("optionsDirAccessFailed", "文件夹访问失败，请重新选择一个可写文件夹。");
  }
});

browseDirectory.addEventListener("click", async () => {
  if (!selectedFolder) return;
  browseDirectory.disabled = true;
  try {
    await window.showOpenFilePicker({ startIn: selectedFolder });
  } catch (error) {
    if (error.name !== "AbortError") localStatus.textContent = t("optionsDirBrowseFailed", "无法浏览自选文件夹，请检查该文件夹是否仍然可访问。");
  } finally {
    browseDirectory.disabled = false;
  }
});

grantDirectory.addEventListener("click", async () => {
  try {
    await selectedFolder.requestPermission({ mode: "readwrite" });
    await updateFolderStatus();
  } catch {
    localStatus.textContent = t("optionsDirGrantFailed", "文件夹授权失败，请重新选择文件夹。");
  }
});

async function requestMediaAccess(button, origins) {
  if (!origins.length) return;
  button.disabled = true;
  try {
    const granted = await chrome.permissions.request({ origins });
    const remaining = await refreshMediaAccess();
    mediaFeedback.textContent = !granted
      ? t("optionsMediaNotAllGranted", "未授予全部站点访问权限。")
      : remaining
        ? t("optionsMediaContinueGrant", "已授权所选站点。请继续授权上方列出的站点。")
        : t("optionsMediaReturnRetry", "可以返回 Instagram 重试。");
  } catch {
    mediaFeedback.textContent = t("optionsMediaGrantFailed", "站点授权失败，请重试。");
  } finally {
    button.disabled = false;
  }
}

grantCdn.addEventListener("click", () => requestMediaAccess(grantCdn, [MEDIA_CDN]));
grantMedia.addEventListener("click", () => requestMediaAccess(grantMedia, pendingOrigins));

const meta = PhotoPocketMetaProfile;
const metaForm = document.getElementById("meta-discovery");
const metaAccount = document.getElementById("meta-account");
const metaToken = document.getElementById("meta-token");
const connectMeta = document.getElementById("connect-meta");
const clearMeta = document.getElementById("clear-meta");
const metaFeedback = document.getElementById("meta-feedback");
const metaOrigins = { origins: [meta.permission] };

async function refreshMetaSettings() {
  const { [meta.settingsKey]: settings } = await chrome.storage.session.get(meta.settingsKey);
  const saved = meta.validSettings(settings);
  clearMeta.hidden = !saved;
  if (!saved) {
    metaFeedback.textContent = t("optionsMetaUnconfigured", "未配置 Meta。全量下载会在当前 Instagram 网页自动加载。");
    return;
  }
  metaAccount.value = settings.id;
  metaFeedback.textContent = await chrome.permissions.contains(metaOrigins)
    ? t("optionsMetaSaved", "凭据已保存。首次查询时会验证权限和令牌。")
    : t("optionsMetaRegrant", "已保存凭据，请重新授权 Meta 站点。");
}

metaForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const settings = { id: metaAccount.value.trim(), token: metaToken.value.trim() };
  if (!meta.validSettings(settings)) {
    metaFeedback.textContent = t("optionsMetaCheckCreds", "请检查专业账号 ID 和访问令牌。");
    return;
  }
  connectMeta.disabled = clearMeta.disabled = true;
  try {
    if (await chrome.permissions.request(metaOrigins)) {
      await chrome.storage.session.set({ [meta.settingsKey]: settings });
      metaToken.value = "";
      await refreshMetaSettings();
    } else metaFeedback.textContent = t("optionsMetaNotGranted", "Meta 站点未获授权。");
  } catch {
    metaFeedback.textContent = t("optionsMetaSaveFailed", "Meta 设置未能保存，请重试。");
  } finally {
    connectMeta.disabled = clearMeta.disabled = false;
  }
});

clearMeta.addEventListener("click", async () => {
  connectMeta.disabled = clearMeta.disabled = true;
  try {
    await chrome.storage.session.remove(meta.settingsKey);
    metaAccount.value = metaToken.value = "";
    await refreshMetaSettings();
  } catch {
    metaFeedback.textContent = t("optionsMetaClearFailed", "Meta 设置未能清除，请重试。");
  } finally {
    connectMeta.disabled = clearMeta.disabled = false;
  }
});

void refreshMetaSettings().catch(() => { metaFeedback.textContent = t("optionsMetaReadFailed", "Meta 设置未能读取，请重试。"); });

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && PENDING_KEY in changes) {
    mediaFeedback.textContent = "";
    void refreshMediaAccess().catch(() => {});
  }
});

async function initialize() {
  const [stored, handle] = await Promise.all([
    chrome.storage.local.get("downloadSettings"), folderHandle().catch(() => null)
  ]);
  const settings = normalize(stored.downloadSettings);
  destination.value = settings.destination;
  localPathInput.value = settings.localPath || "";
  showSavedPathInput.checked = settings.showSavedPath !== false;
  folderInput.value = settings.folder;
  layoutInput.value = settings.groups ? "custom" : settings.profileFolders ? "profile" : settings.postFolders ? "post" : "flat";
  groups.forEach((group, index) => { group.value = settings.groups?.[index] ?? ""; });
  namingInput.value = settings.naming;
  templateInput.value = settings.template;
  selectedFolder = handle;
  await updateFolderStatus();
  fields.disabled = false;
}

initialize().catch(() => { feedback.textContent = t("optionsLoadFailed", "设置读取失败，请重新打开此页。"); });
void refreshMediaAccess().catch(() => {});
