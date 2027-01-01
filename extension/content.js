(() => {
  const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));
  const { MAX_ITEMS, postCode, postReference, photoKey } = PhotoPocketMedia;
  const { embeddedPost, EMBEDDED_SCRIPTS, metadata, readPhoto, readFrame, readPostData, pageCarousel, downloadStatus,
    downloadNeedsRefresh, RELOAD_DOWNLOAD_LABEL } = PhotoPocketMediaSources;
  const { start: startProgress } = PhotoPocketDownloadProgress;
  const groups = new Map();
  const states = new Map();
  const controls = new Map();
  let pathname = "";
  let timer;
  let readingAll = false;

  function articleReference(article) {
    const reference = (link) => postReference(link.getAttribute("href"), location.href);
    for (const time of article.querySelectorAll("time")) {
      const link = time.closest("a[href]");
      const post = link && reference(link);
      if (post) return post;
    }
    for (const link of article.querySelectorAll("a[href]")) {
      const post = reference(link);
      if (post) return post;
    }
    return null;
  }

  function readArticleFrame(article, code, reel = false) {
    return readFrame(article, { accepts: (node, bounds) => {
      const linked = node.closest("a[href]");
      if (linked && postCode(linked.getAttribute("href"), location.href) !== code) return false;
      if (reel && node.tagName !== "VIDEO") return false;
      const style = getComputedStyle(node);
      if (style.visibility !== "visible" || Number(style.opacity) === 0) return false;
      const center = (bounds.left + bounds.right) / 2;
      for (let parent = node.parentElement; parent && parent !== article; parent = parent.parentElement) {
        if (!/^(?:hidden|clip|auto|scroll)$/.test(getComputedStyle(parent).overflowX)) continue;
        const clip = parent.getBoundingClientRect();
        if (center < clip.left || center > clip.right) return false;
      }
      if (reel && article.tagName !== "ARTICLE") {
        const middle = innerHeight / 2;
        return bounds.top < middle && bounds.bottom > middle && center >= 0 && center <= innerWidth;
      }
      return true;
    } });
  }

  function remember(asset, code, thumbnail = false) {
    let group = groups.get(code);
    if (!group) {
      group = new Map();
      groups.set(code, group);
    }
    const { bounds, ...media } = asset;
    const key = photoKey(code, media);
    const existing = group.get(key);
    if (!existing || (existing.thumbnail && !thumbnail) || (existing.thumbnail === thumbnail && media.quality >= existing.quality)) {
      group.set(key, { ...media, index: media.index || existing?.index || 0, key, code, thumbnail });
    } else if (!existing.index && media.index) {
      existing.index = media.index;
    }
  }

  function ordered(group) {
    if (!group) return [];
    const occupied = new Set([...group.values()].map((item) => item.index).filter(Boolean));
    let index = 1;
    const items = [...group.values()].map((item) => {
      if (item.index) return item;
      while (occupied.has(index)) index++;
      return { ...item, index: index++ };
    });
    return items.sort((a, b) => a.index - b.index);
  }

  function offerRefresh(button) {
    delete button.dataset.submitting;
    button.dataset.refreshPage = "true";
    button.disabled = false;
    button.textContent = RELOAD_DOWNLOAD_LABEL;
    button.title = t("contentReloadedTitle", "拾图已重载。刷新此页面后可重新提交下载。");
  }

  function mediaHost(article, slide) {
    let host = slide.node.parentElement;
    for (let node = host; node; node = node.parentElement) {
      const box = node.getBoundingClientRect();
      if (["left", "top", "right", "bottom"].every((edge) => Math.abs(box[edge] - slide.bounds[edge]) <= 12)) {
        host = node;
      }
      if (node === article) break;
    }
    return host;
  }

  function removeButtons(control) {
    control.positionedHost?.classList.remove("photopocket-media-anchor");
    control.element.remove();
  }

  function mountButtons(article, code, detailed, slide) {
    const host = detailed && slide && mediaHost(article, slide);
    let control = controls.get(article);
    if (detailed && !host && article.tagName !== "ARTICLE") {
      if (control) removeButtons(control);
      controls.delete(article);
      return;
    }
    if (!control?.element.isConnected || control.code !== code) {
      if (control) removeButtons(control);
      const element = document.createElement("div");
      element.className = "photopocket-post-actions";
      element.setAttribute("role", "group");
      element.setAttribute("aria-label", t("contentPostActionsAriaLabel", "帖子下载"));
      const primary = document.createElement("button");
      const all = document.createElement("button");
      control = { article, code, element, primary, all };
      for (const [button, everything] of [[primary, false], [all, true]]) {
        button.type = "button";
        button.className = "photopocket-save";
        button.addEventListener("click", (event) => submitPost(control, button, everything, event));
      }
      element.append(primary, all);
      controls.set(article, control);
    }

    const { element } = control;
    const layout = getComputedStyle(article);
    const row = ["flex", "inline-flex"].includes(layout.display) && layout.flexDirection.startsWith("row");
    const target = host || article.querySelector("header") || (row && article.lastElementChild) || article;
    if (element.parentElement !== target || control.onMedia !== Boolean(host)) {
      control.positionedHost?.classList.remove("photopocket-media-anchor");
      control.positionedHost = null;
      control.onMedia = Boolean(host);
      element.className = host ? "photopocket-post-actions photopocket-post-actions--media" : "photopocket-post-actions";
      if (host) {
        if (getComputedStyle(host).position === "static") {
          host.classList.add("photopocket-media-anchor");
          control.positionedHost = host;
        }
        target.append(element);
      } else {
        element.style.left = element.style.top = element.style.maxWidth = "";
        target.prepend(element);
      }
    }
    if (host) {
      const box = host.getBoundingClientRect();
      const inset = 12;
      element.style.left = `${Math.max(0, slide.bounds.left - box.left - host.clientLeft + host.scrollLeft) + inset}px`;
      element.style.top = `${Math.max(0, slide.bounds.top - box.top - host.clientTop + host.scrollTop) + inset}px`;
      element.style.maxWidth = `${Math.max(0, slide.bounds.width - inset * 2)}px`;
    }
    updateButtons(control);
  }

  function buttonBusy(button) {
    return button.dataset.submitting === "true" || button.dataset.refreshPage === "true" || Boolean(button.dataset.permissionAction);
  }

  function setAction(button, label, disabled, title) {
    if (buttonBusy(button)) return;
    button.disabled = disabled;
    button.title = title;
    if (button.textContent !== label) button.textContent = label;
  }

  function updateButtons(control) {
    const { code, primary, all } = control;
    const state = states.get(code);
    if (!state) return;
    const items = ordered(groups.get(code));
    const photos = items.some((item) => item.kind === "photo");
    const photoControls = state.kind !== "reel" && (photos || state.carousel);
    all.hidden = !photoControls;
    if (photoControls) {
      setAction(primary, t("contentDownloadSingle", "↓ 下载单张"), !state.currentPhoto,
        state.currentPhoto ? t("contentDownloadSingleTitle", "保存当前显示的照片") : t("contentNoPhotoTitle", "当前没有可保存的照片"));
      setAction(all, t("contentDownloadAll", "↓ 下载此帖全部照片"), readingAll, t("contentDownloadAllTitle", "收集并保存这条帖子里的照片"));
    } else {
      const label = items.length > 1
        ? t("contentDownloadVideoCount", "↓ 下载视频（$1 项）", [Math.min(items.length, MAX_ITEMS)])
        : t("contentDownloadVideo", "↓ 下载视频");
      setAction(primary, items.length ? label : t("videoNoDirectUrl", "当前视频没有可下载的文件地址"), !items.length, "");
    }
  }

  async function allPostPhotos(control, progress) {
    const { article, code } = control;
    const state = states.get(code);
    const cached = ordered(groups.get(code)).filter((item) => item.kind === "photo");
    const expected = Math.max(state?.expected || 0, state?.carousel ? 2 : 1);
    const visiblePhoto = Boolean(state?.currentPhoto);
    if ((state?.complete && state.expected >= expected && (cached.length || !visiblePhoto))
        || (!state?.carousel && cached.length === 1)) {
      return { items: cached, incomplete: false };
    }

    readingAll = true;
    try {
      const permalink = postCode(location.href) === code ? location.href : articlePermalink(article, code);
      const present = embeddedPost(document.querySelectorAll(EMBEDDED_SCRIPTS), code);
      const minimum = Math.max(expected, present?.expected || 0);
      const complete = (data) => data?.photosComplete && data.expected >= minimum
        && (!visiblePhoto || data.items.some((item) => item.kind === "photo"));
      let result = complete(present) ? present : pageCarousel(code);
      if (!complete(result)) {
        result = await readPostData({ code, kind: "post", permalink }, location.href, {
          allowEmbed: true, photosOnly: true, expected: minimum, onEmbed: () => progress.prepare(t("statusLoadingCarousel", "正在后台加载完整轮播…"))
        });
        if (!complete(result)) {
          const loaded = pageCarousel(code);
          if (complete(loaded)) result = loaded;
        }
      }
      const fresh = (result?.items || []).filter((item) => item.kind === "photo").map((item) => ({
        ...item, code, key: photoKey(code, item), author: result.author || state?.author,
        date: result.date || state?.date, time: result.time || state?.time
      }));
      if (complete(result)) return { items: fresh, incomplete: false };
      const found = new Map([...cached, ...fresh].map((item) => [item.key, item]));
      return { items: [...found.values()].sort((a, b) => a.index - b.index), incomplete: true,
        expected: Math.max(result?.expected || 0, present?.expected || 0, state?.expected || 0) };
    } finally {
      readingAll = false;
      for (const active of controls.values()) updateButtons(active);
    }
  }

  async function submitPost(control, button, everything, event) {
    if (!event.isTrusted || button.disabled) return;
    event.preventDefault();
    event.stopPropagation();
    if (button.dataset.refreshPage === "true") {
      location.reload();
      return;
    }
    if (downloadNeedsRefresh(chrome.runtime)) {
      offerRefresh(button);
      return;
    }
    if (button.dataset.permissionAction === "settings") {
      button.disabled = true;
      try {
        const opened = await chrome.runtime.sendMessage({ type: "photo-pocket:media-settings" });
        if (opened?.ok) {
          button.dataset.permissionAction = "retry";
          button.textContent = t("actionRetryAfterGrant", "授权后点击重试");
        } else {
          button.title = t("contentOpenSettingsFailedTitle", "打开失败。可在拾图弹窗中点击下载设置。");
        }
      } catch (error) {
        if (downloadNeedsRefresh(chrome.runtime, error)) offerRefresh(button);
        else button.title = t("contentOpenSettingsHintTitle", "可在拾图弹窗中点击下载设置。");
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (everything && readingAll) return;
    const { article, code } = control;
    scan();
    if (controls.get(article) !== control) return;
    delete button.dataset.permissionAction;
    button.dataset.submitting = "true";
    button.disabled = true;
    button.textContent = everything ? t("contentCollectingPhotos", "正在收集照片…") : t("statusSubmitting", "正在提交…");
    let delay = 2200;
    const progress = startProgress(everything ? t("statusReadingPostPhotos", "正在读取此帖照片…") : t("contentPreparingDownload", "正在准备下载…"));
    try {
      const state = states.get(code);
      const { items, incomplete, expected } = everything ? await allPostPhotos(control, progress) : {
        items: control.all.hidden ? ordered(groups.get(code)).filter((item) => item.kind === "video")
          : [state?.currentPhoto].filter(Boolean),
        incomplete: false
      };
      if (controls.get(article) !== control) {
        progress.finish(t("contentLeftPost", "已离开帖子。"));
        return;
      }
      if (incomplete || items.length > MAX_ITEMS) {
        const count = expected > items.length
          ? t("contentIncompleteCountExpected", "当前读到 $1 张照片，轮播共 $2 项。", [items.length, expected])
          : t("contentIncompleteCount", "当前读到 $1 张照片。", [items.length]);
        button.textContent = t("contentIncompleteRetry", "整组未读取完整，点击重试");
        progress.finish(t("contentIncompleteProgress", "整组未读取完整。 $1 下载尚未开始。", [count]));
        delay = 5400;
        return;
      }
      const selected = items;
      if (!selected.length) {
        button.textContent = everything ? t("contentNoPhotosFound", "此帖未发现可下载的照片") : t("contentPhotoUnrecognized", "当前照片尚未识别，请重试");
        progress.finish(button.textContent);
        return;
      }
      const response = await chrome.runtime.sendMessage({ type: "photo-pocket:download", items: selected });
      void progress.track(response, selected.length);
      if (response?.action === "authorize-media") {
        delete button.dataset.submitting;
        button.dataset.permissionAction = "settings";
        button.textContent = t("contentOpenMediaSettings", "打开媒体授权设置");
        button.title = response.error;
        button.disabled = false;
        return;
      }
      button.textContent = downloadStatus(response, selected.length);
      if (!response || response.error) delay = 5400;
    } catch (error) {
      if (downloadNeedsRefresh(chrome.runtime, error)) offerRefresh(button);
      else button.textContent = everything ? t("contentReadFailedRetry", "读取失败，请重试") : downloadStatus(null, 1);
      progress.finish(button.textContent);
    } finally {
      if (button.dataset.refreshPage !== "true" && !button.dataset.permissionAction) {
        setTimeout(() => {
          delete button.dataset.submitting;
          if (controls.get(article) === control) updateButtons(control);
        }, delay);
      }
    }
  }

  function articlePermalink(article, code) {
    for (const link of article.querySelectorAll("a[href]")) {
      const href = link.getAttribute("href");
      if (postCode(href, location.href) === code) return href;
    }
    return undefined;
  }

  function scanArticle(article, code, reference, detailed = false) {
    const frame = readArticleFrame(article, code, reference?.kind === "reel");
    const info = metadata(article, location.href, code);
    const onPermalink = postCode(location.href) === code;
    const payload = onPermalink && frame.signature && embeddedPost(
      document.querySelectorAll(EMBEDDED_SCRIPTS), code);
    const embedded = payload && (!frame.videoPresent || payload.unavailableVideo
      || payload.items.some(({ kind }) => kind === "video")) ? payload : null;
    const details = {
      author: embedded?.author || info.author || undefined,
      date: embedded?.date || info.date || undefined,
      time: embedded?.time || info.time || undefined
    };
    const group = groups.get(code);
    for (const filename of frame.covers) group?.delete(photoKey(code, { filename }));
    if (embedded) {
      if (embedded.complete) groups.delete(code);
      for (const item of embedded.items) {
        if (reference?.kind === "reel" && item.kind !== "video") continue;
        const dom = frame.items.find((asset) => asset.filename === item.filename && asset.kind === item.kind);
        const remembered = group?.get(photoKey(code, item));
        const preferred = [item, dom, remembered].filter(Boolean).reduce((best, current) =>
          current.quality > best.quality ? current : best);
        remember({ ...preferred, index: item.index, ...details }, code);
      }
    }
    if (!embedded?.complete) {
      const currentIndex = onPermalink && Number(new URL(location.href).searchParams.get("img_index"));
      for (const item of frame.items) {
        const fixedIndex = Number.isInteger(currentIndex) && currentIndex > 0 && currentIndex <= MAX_ITEMS;
        const occupied = [...(groups.get(code)?.values() || [])].some((stored) =>
          stored.index === currentIndex && stored.filename !== item.filename);
        const index = item.index || (frame.items.length === 1 && fixedIndex && !occupied ? currentIndex : 0);
        remember({ ...item, index, ...details }, code);
      }
    }
    const slideIndex = onPermalink ? Number(new URL(location.href).searchParams.get("img_index")) : 0;
    const currentSlide = (slideIndex > 0 && frame.slides.find(({ index }) => index === slideIndex)) || frame.slides[0];
    const active = currentSlide?.asset;
    const currentPhoto = active?.kind === "photo" ? (
      ordered(groups.get(code)).find((item) => item.key === photoKey(code, active))
        || { ...active, ...details, code, index: active.index || slideIndex || 1 }
    ) : null;
    const expected = embedded?.expected || 0;
    const carousel = expected > 1 || slideIndex > 1 || Boolean(carouselNext(article) || carouselPrevious(article))
      || (groups.get(code)?.size || 0) > 1;
    const state = { ...details, kind: reference?.kind, currentPhoto, carousel, expected, complete: embedded?.complete === true,
      unavailableVideo: embedded?.complete !== true && (frame.unavailableVideo || embedded?.unavailableVideo === true) };
    states.set(code, state);
    if (groups.get(code)?.size || state.unavailableVideo || state.carousel) {
      mountButtons(article, code, detailed, currentSlide);
    } else {
      const control = controls.get(article);
      if (control) removeButtons(control);
      controls.delete(article);
    }
    return state;
  }

  function scanGrid(root) {
    for (const link of root.querySelectorAll("a[href*='/p/']")) {
      if (link.closest("article, [role='dialog']")) continue;
      const code = postCode(link.getAttribute("href"), location.href);
      const image = link.querySelector("img");
      const labels = Array.from(link.querySelectorAll("svg[aria-label], svg title, [role='img'][aria-label]"));
      const hasVideo = labels.some((icon) => /reel|video|视频|影片|carousel|轮播|輪播|相册|多张|多張/i
        .test(icon.getAttribute("aria-label") || icon.textContent));
      if (!code || !image || hasVideo || link.querySelector("video")) continue;
      if (image.closest("[hidden], [aria-hidden='true']")) continue;
      const bounds = image.getBoundingClientRect();
      if (Math.min(bounds.width, bounds.height) < 80) continue;
      const photo = readPhoto(image);
      if (photo) remember(photo, code, true);
    }
  }

  function detailedArticle(root, articles, code) {
    const candidates = articles.map((article) => ({ article, code: articleReference(article)?.code }));
    return candidates.find((candidate) => candidate.code === code)?.article
      || candidates.find((candidate) => !candidate.code)?.article
      || (articles.length ? null : root);
  }

  function scan() {
    if (pathname !== location.pathname) {
      pathname = location.pathname;
      groups.clear();
      states.clear();
    }

    const story = globalThis.PhotoPocketStories?.scan();
    if (story || /^\/stories(?:\/|$)/i.test(location.pathname)) {
      for (const control of controls.values()) removeButtons(control);
      controls.clear();
      return story || { photos: [], unavailableVideo: false };
    }

    const reference = postReference(location.href);
    const pageCode = reference?.code;
    const modal = Array.from(document.querySelectorAll("[role='dialog']")).findLast((dialog) => {
      if (!dialog.getBoundingClientRect().width) return false;
      const code = articleReference(dialog)?.code;
      if (code) return !pageCode || pageCode === code;
      return pageCode && dialog.querySelector("article img, article video");
    });
    const root = modal || document.querySelector("main") || document.body;
    const articles = Array.from(root.querySelectorAll("article"));
    const activeNodes = new Set();

    if (pageCode || modal) {
      const activeReference = reference || articleReference(modal);
      const article = detailedArticle(root, articles, activeReference.code);
      if (article) {
        scanArticle(article, activeReference.code, activeReference, true);
        activeNodes.add(article);
      }
    } else {
      for (const article of articles) {
        const entry = articleReference(article);
        if (!entry) continue;
        scanArticle(article, entry.code, entry);
        activeNodes.add(article);
      }
      scanGrid(root);
    }

    for (const [node, control] of controls) {
      if (activeNodes.has(node)) continue;
      removeButtons(control);
      controls.delete(node);
    }

    const visibleCode = pageCode || (modal && articleReference(modal)?.code);
    const visibleGroups = visibleCode ? [groups.get(visibleCode)] : groups.values();
    const unavailableVideo = visibleCode ? states.get(visibleCode)?.unavailableVideo === true
      : [...states.values()].some((state) => state.unavailableVideo);
    return { photos: Array.from(visibleGroups).flatMap(ordered), unavailableVideo };
  }

  const NEXT_LABEL = /^(?:next(?: (?:photo|image|slide))?|下一(?:张|張|页|頁|步|个|個)|向右|次へ|다음|suivant|weiter|siguiente|avanti|próximo)$/i;

  const PREVIOUS_LABEL = /^(?:previous(?: (?:photo|image|slide))?|prev|上一(?:张|張|页|頁|步|个|個)|向左|前へ|이전|précédent|zurück|anterior|indietro)$/i;

  function carouselNext(article) {
    return carouselButton(article, NEXT_LABEL);
  }

  function carouselPrevious(article) {
    return carouselButton(article, PREVIOUS_LABEL);
  }

  function carouselButton(article, pattern) {
    for (const candidate of article.querySelectorAll("button, [role='button'], svg[aria-label]")) {
      const button = candidate.closest("button, [role='button']");
      const label = candidate.getAttribute("aria-label") || candidate.getAttribute("title") || candidate.textContent;
      if (button && !button.disabled && !button.closest("[hidden], [aria-hidden='true'], [aria-disabled='true']")
          && pattern.test(label.trim()) && button.getBoundingClientRect().width > 0
          && getComputedStyle(button).visibility === "visible") return button;
    }
    return null;
  }

  function scheduleScan() {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      scan();
    }, 240);
  }

  new MutationObserver(scheduleScan).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["src", "srcset", "poster", "href", "aria-hidden", "hidden"]
  });
  document.addEventListener("load", scheduleScan, true);
  document.addEventListener("loadedmetadata", scheduleScan, true);
  window.addEventListener("popstate", scheduleScan);
  window.addEventListener("resize", scheduleScan);
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message?.type === "photo-pocket:scan") {
      const { photos, story, unavailableVideo } = scan();
      respond({ photos: photos.slice(-MAX_ITEMS), limited: photos.length > MAX_ITEMS, story, unavailableVideo });
    }
  });
  scan();
})();
