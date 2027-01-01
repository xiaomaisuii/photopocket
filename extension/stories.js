globalThis.PhotoPocketStories = (() => {
  const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));
  const { instagramPage, MAX_ITEMS, photoKey } = PhotoPocketMedia;
  const { readFrame, metadata, ownerFromLink, downloadStatus,
    downloadNeedsRefresh, RELOAD_DOWNLOAD_LABEL } = PhotoPocketMediaSources;

  function storyReference(value) {
    const url = instagramPage(value);
    const match = url?.pathname.match(/^\/stories\/([a-z0-9_][\w.]{0,29})\/(\d{1,40})\/?$/i);
    if (!match) return null;
    const name = match[1].toLowerCase();
    const kind = name === "highlights" ? "highlight" : "story";
    return { kind, group: kind === "highlight" ? `highlight-${match[2]}` : name,
      code: `${kind}-${match[2]}`, author: kind === "story" ? name : "" };
  }

  function createStoryCollection() {
    const seen = new Map();
    let group = "";
    let previousCode = "";
    let previousFilename = "";
    return {
      read(reference, asset, info = {}) {
        if (group !== reference?.group) {
          group = reference?.group || "";
          seen.clear();
        }
        if (!reference) {
          previousCode = "";
          previousFilename = "";
          return null;
        }
        let current = null;
        if (asset && (previousCode === reference.code || previousFilename !== asset.filename)) {
          const key = photoKey(reference.code, asset);
          const existing = seen.get(key);
          const { bounds, ...media } = asset;
          current = { ...media, key, code: reference.code, index: existing?.index ?? seen.size + 1,
            author: reference.author || info.author || existing?.author,
            date: info.date || existing?.date, time: info.time || existing?.time, thumbnail: false };
          if (existing && existing.quality > current.quality) {
            Object.assign(current, { quality: existing.quality, url: existing.url, previewUrl: existing.previewUrl });
          }
          if (existing || seen.size < MAX_ITEMS) seen.set(key, current);
          previousCode = reference.code;
          previousFilename = asset.filename;
        }
        return { current, photos: [...seen.values()], story: reference.kind };
      }
    };
  }

  const collection = createStoryCollection();
  let controls;
  let status;
  let currentButton;
  let groupButton;
  let busy = false;
  let reloadRequired = false;
  let timer;

  function visibleInViewer(node, bounds) {
    const style = getComputedStyle(node);
    if (style.visibility !== "visible" || Number(style.opacity) === 0) return false;
    const center = innerWidth / 2;
    const verticalOverlap = Math.min(bounds.bottom, innerHeight) - Math.max(bounds.top, 0);
    return bounds.left < center && bounds.right > center && verticalOverlap > bounds.height / 2;
  }

  function viewerRoot() {
    const dialog = [...document.querySelectorAll("[role='dialog']")].findLast((node) => {
      const bounds = node.getBoundingClientRect();
      return bounds.width > 0 && bounds.height > 0 && getComputedStyle(node).visibility === "visible";
    });
    return dialog || document.querySelector("main, [role='main']") || document.body;
  }

  function scan() {
    const reference = storyReference(location.href);
    if (!reference) return collection.read(null);
    const root = viewerRoot();
    const frame = readFrame(root, { accepts: visibleInViewer });
    const asset = frame.items.find((item) => item.kind === "video") || (!frame.unavailableVideo && frame.items[0]);
    const info = metadata(root, location.href);
    // Instagram can leave the previous owner's viewer mounted during a route transition.
    if (reference.author && info.author && info.author.toLowerCase() !== reference.author) {
      const ownerLink = [...root.querySelectorAll("header a[href]")].find((link) =>
        ownerFromLink(link.getAttribute("href"), location.href).toLowerCase() === reference.author);
      if (!ownerLink) {
        collection.read(reference);
        return { story: reference.kind, photos: [], current: null, unavailableVideo: false };
      }
    }
    const snapshot = collection.read(reference, asset, info);
    return { ...snapshot, photos: frame.signature ? snapshot.photos : [], unavailableVideo: frame.unavailableVideo };
  }

  function label(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function mountControls() {
    if (controls?.isConnected) return;
    controls = document.createElement("div");
    controls.setAttribute("aria-label", t("storyControlsAriaLabel", "拾图快拍下载"));
    Object.assign(controls.style, { position: "fixed", zIndex: "2147483645", bottom: "16px", left: "12px" });
    status = document.createElement("div");
    status.setAttribute("role", "status");
    Object.assign(status.style, { color: "#124c3e", background: "#edf7f3", padding: "4px 8px", borderRadius: "5px" });
    status.hidden = true;
    currentButton = document.createElement("button");
    groupButton = document.createElement("button");
    for (const button of [currentButton, groupButton]) {
      button.type = "button";
      button.className = "photopocket-save";
      button.addEventListener("click", (event) => submit(event, button === groupButton));
    }
    controls.append(currentButton, groupButton, status);
    document.body.append(controls);
  }

  function refresh() {
    const snapshot = scan();
    if (!snapshot || (!snapshot.current && !snapshot.photos.length && !snapshot.unavailableVideo)) {
      controls?.remove();
      return;
    }
    mountControls();
    if (reloadRequired) {
      currentButton.style.display = "";
      currentButton.disabled = false;
      groupButton.style.display = "none";
      status.hidden = true;
      label(currentButton, RELOAD_DOWNLOAD_LABEL);
      return;
    }
    const isHighlight = snapshot.story === "highlight";
    currentButton.style.display = snapshot.current ? "" : "none";
    currentButton.disabled = busy;
    groupButton.style.display = snapshot.photos.length < 2 ? "none" : "";
    groupButton.disabled = busy;
    label(currentButton, isHighlight ? t("storyDownloadCurrentHighlight", "↓ 下载当前精选快拍") : t("storyDownloadCurrent", "↓ 下载当前快拍"));
    label(groupButton, isHighlight
      ? t("storyDownloadGroupHighlight", "↓ 下载同组已浏览精选快拍（$1 项）", [snapshot.photos.length])
      : t("storyDownloadGroup", "↓ 下载同组已浏览快拍（$1 项）", [snapshot.photos.length]));
    if (!busy && (!snapshot.current || status.dataset.state === "unavailable")) {
      status.dataset.state = snapshot.unavailableVideo ? "unavailable" : "";
      status.hidden = !snapshot.unavailableVideo;
      label(status, snapshot.unavailableVideo ? t("videoNoDirectUrl", "当前视频没有可下载的文件地址") : "");
    }
  }

  async function submit(event, group) {
    if (!event.isTrusted || busy) return;
    event.preventDefault();
    event.stopPropagation();
    if (reloadRequired) {
      location.reload();
      return;
    }
    if (downloadNeedsRefresh(chrome.runtime)) {
      reloadRequired = true;
      refresh();
      return;
    }
    const snapshot = scan();
    const items = group ? snapshot?.photos : [snapshot?.current].filter(Boolean);
    if (!items?.length) return;
    const message = status;
    busy = true;
    refresh();
    message.hidden = false;
    message.dataset.state = "";
    label(message, t("statusSubmitting", "正在提交…"));
    let delay = 2200;
    const progress = PhotoPocketDownloadProgress.start(t("storyPreparing", "正在准备下载快拍…"));
    try {
      const result = await chrome.runtime.sendMessage({ type: "photo-pocket:download", items });
      void progress.track(result, items.length);
      label(message, downloadStatus(result, items.length));
      if (!result || result.error) delay = 5400;
    } catch (error) {
      progress.finish(t("storySubmitFailed", "下载未提交，请重试。"));
      if (downloadNeedsRefresh(chrome.runtime, error)) reloadRequired = true;
      else label(message, downloadStatus(null, items.length));
    } finally {
      busy = false;
      setTimeout(() => { message.hidden = true; refresh(); }, delay);
      refresh();
    }
  }

  function scheduleScan() {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      refresh();
    }, 240);
  }

  if (typeof document !== "undefined") {
    new MutationObserver(scheduleScan).observe(document.body, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ["src", "srcset", "poster", "href", "aria-hidden", "hidden"]
    });
    document.addEventListener("load", scheduleScan, true);
    document.addEventListener("loadedmetadata", scheduleScan, true);
    document.addEventListener("transitionend", scheduleScan, true);
    window.addEventListener("popstate", scheduleScan);
    refresh();
  }

  return { storyReference, createStoryCollection, scan };
})();
