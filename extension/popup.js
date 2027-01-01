const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));
globalThis.PhotoPocketI18n?.apply();
const $ = (id) => document.getElementById(id);
const elements = {
  refresh: $("refresh"),
  toolbar: $("toolbar"),
  count: $("count"),
  selectAll: $("select-all"),
  empty: $("empty"),
  emptyTitle: $("empty-title"),
  emptyCopy: $("empty-copy"),
  openInstagram: $("open-instagram"),
  gallery: $("gallery"),
  download: $("download"),
  downloadZip: $("download-zip"),
  downloadLabel: $("download-label"),
  status: $("status"),
  limit: $("limit")
};

let photos = [];
let selected = new Set();
let busy = false;

function showEmpty(title, text, showInstagram = false) {
  elements.emptyTitle.textContent = title;
  elements.emptyCopy.textContent = text;
  elements.openInstagram.hidden = !showInstagram;
}

function updateSelection() {
  for (const checkbox of elements.gallery.querySelectorAll("input")) {
    checkbox.checked = selected.has(checkbox.value);
    checkbox.disabled = busy;
  }
  elements.refresh.disabled = busy;
  elements.selectAll.disabled = busy;
  elements.selectAll.textContent = selected.size === photos.length ? t("popupDeselectAll", "取消全选") : t("popupSelectAll", "全选");
  elements.download.disabled = busy || !selected.size;
  elements.downloadZip.disabled = busy || !selected.size;
  elements.downloadLabel.textContent = selected.size
    ? t("popupDownloadSelectedCount", "下载所选（$1 项）", [selected.size])
    : t("popupDownloadSelected", "下载所选");
}

function renderPhotos() {
  elements.count.textContent = t("popupCurrentMediaCount", "当前页媒体 · $1 项", [photos.length]);
  elements.gallery.hidden = !photos.length;
  elements.toolbar.hidden = !photos.length;
  elements.empty.hidden = Boolean(photos.length);
  const items = photos.map((photo, index) => {
    const item = document.createElement("li");
    const tile = document.createElement("label");
    tile.className = "tile";
    if (photo.previewUrl) {
      const preview = document.createElement("img");
      preview.alt = photo.alt || t("popupPreviewAlt", "预览 $1", [index + 1]);
      preview.loading = "lazy";
      preview.src = photo.previewUrl;
      tile.append(preview);
    }
    if (photo.kind === "video") {
      const type = document.createElement("span");
      type.className = "tile-type";
      type.textContent = t("mediaTypeVideo", "视频");
      tile.append(type);
    }
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = photo.key;
    checkbox.setAttribute("aria-label",
      (photo.kind === "video" ? t("popupSelectVideoIndex", "选择视频 $1", [index + 1]) : t("popupSelectPhotoIndex", "选择照片 $1", [index + 1]))
      + (photo.thumbnail ? t("popupThumbnailSuffix", "（网格预览图）") : ""));
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selected.add(photo.key);
      else selected.delete(photo.key);
      updateSelection();
    });
    tile.append(checkbox);
    item.append(tile);
    return item;
  });
  elements.gallery.replaceChildren(...items);
  updateSelection();
}

async function scanPage() {
  if (busy) return;
  const previousKeys = new Set(photos.map((photo) => photo.key));
  busy = true;
  updateSelection();
  elements.status.textContent = t("popupScanningStatus", "正在扫描当前页…");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url && !/^https:\/\/(?:www\.)?instagram\.com\//.test(tab.url)) {
      photos = [];
      selected.clear();
      showEmpty(t("popupOpenIgTitle", "打开 Instagram 开始"), t("popupOpenIgCopy", "浏览帖子或主页，再点击拾图。"), true);
      elements.status.textContent = t("popupChromePathHint", "保存的位置由 Chrome 下载设置决定。");
      return;
    }

    const result = await chrome.tabs.sendMessage(tab.id, { type: "photo-pocket:scan" });
    photos = result.photos;
    selected = new Set(photos.filter((photo) =>
      !previousKeys.has(photo.key) || selected.has(photo.key)).map((photo) => photo.key));
    elements.limit.hidden = !result.limited;
    showEmpty(t("popupNoMediaTitle", "还没有找到媒体"), t("popupNoMediaCopy", "打开一条帖子或滚动页面，然后重新扫描。"));
    elements.status.textContent = result.unavailableVideo
      ? t("popupStreamVideoHint", "部分视频仅提供流式播放，当前无法直接保存。")
      : photos.some((photo) => photo.thumbnail)
      ? t("popupGridPreviewHint", "网格中保存的是预览图。打开帖子可获取较大版本。")
      : result.story ? t("popupStoryHint", "翻阅当前系列，拾图会收集已经显示的媒体。") : t("popupCarouselHint", "相册翻页后会继续收集媒体。");
  } catch {
    photos = [];
    selected.clear();
    showEmpty(t("popupScanErrorTitle", "暂时无法扫描"), t("popupScanErrorCopy", "如果已打开 Instagram，请刷新网页后再试。"), true);
    elements.status.textContent = t("popupReloadTabHint", "扩展启用前已打开的标签页需要刷新一次。");
  } finally {
    if (!photos.length) elements.limit.hidden = true;
    busy = false;
    renderPhotos();
  }
}

elements.selectAll.addEventListener("click", () => {
  selected = selected.size === photos.length ? new Set() : new Set(photos.map((photo) => photo.key));
  updateSelection();
});
elements.refresh.addEventListener("click", scanPage);
$("settings").addEventListener("click", () => {
  if ($("settings").dataset.mediaAccess === "true") {
    chrome.tabs.create({ url: chrome.runtime.getURL("options.html#media-access-title") });
  } else {
    chrome.runtime.openOptionsPage();
  }
});
$("batch-links").addEventListener("click", () => chrome.tabs.create({ url: chrome.runtime.getURL("batch.html") }));
elements.openInstagram.addEventListener("click", () => chrome.tabs.create({ url: "https://www.instagram.com/" }));
const downloadFolderButton = $("open-download-folder");
downloadFolderButton.addEventListener("click", async () => {
  const status = $("download-folder-status");
  status.textContent = "";
  downloadFolderButton.disabled = true;
  try {
    // Called directly from the click so Chrome sees the user's gesture.
    const result = await PhotoPocketReveal.reveal();
    if (result.action === "directory") {
      await chrome.tabs.create({ url: chrome.runtime.getURL("options.html#save-location") });
    }
  } catch {
    status.textContent = t("popupOpenFolderError", "无法打开下载文件夹，请重试。");
  } finally {
    downloadFolderButton.disabled = false;
  }
});

async function downloadSelected(format) {
  if (busy || !selected.size) return;
  const items = photos.filter((photo) => selected.has(photo.key));
  busy = true;
  updateSelection();
  elements.status.textContent = format === "zip"
    ? t("popupPackingZip", "正在打包 $1 项媒体…", [items.length])
    : t("popupProcessingMedia", "正在处理 $1 项媒体…", [items.length]);
  const progress = PhotoPocketDownloadProgress.start(elements.status.textContent, $("download-progress"));
  try {
    const result = await chrome.runtime.sendMessage({ type: "photo-pocket:download", items, format });
    void progress.track(result, items.length);
    const { queued = [], saved = [], error, action } = result || {};
    $("settings").dataset.mediaAccess = String(action === "authorize-media");
    $("settings").textContent = action === "authorize-media" ? t("popupMediaAccessBtn", "媒体授权") : t("popupSettings", "下载设置");
    const failed = items.filter((_, index) => queued[index] !== true && saved[index] !== true);
    selected = new Set(failed.map((photo) => photo.key));
    const total = items.length - failed.length;
    elements.status.textContent = error || (failed.length
      ? t("popupProcessedWithFailures", "已处理 $1 项，$2 项失败，可重试。", [total, failed.length])
      : saved.filter(Boolean).length ? t("popupSavedCount", "已保存 $1 项。", [total]) : t("popupSubmittedCount", "已提交 $1 项，请查看 Chrome 下载记录。", [total]));
  } catch {
    elements.status.textContent = t("popupSubmitFailed", "下载未提交。请重新扫描后再试。");
    progress.finish(elements.status.textContent);
  } finally {
    busy = false;
    updateSelection();
  }
}
elements.download.addEventListener("click", () => downloadSelected("files"));
elements.downloadZip.addEventListener("click", () => downloadSelected("zip"));
scanPage();
