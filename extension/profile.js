(() => {
  const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));
  const { listPosts, discoverPosts, postReport } = PhotoPocketProfileJob;
  const { batchSource, normalizeOptions, entriesFrom, dateMatch, publicationDate } = PhotoPocketJob;
  const maxPosts = 20000;
  const { MAX_ITEMS, postReference } = PhotoPocketMedia;
  const { embeddedPost, pageCarousel, readPhoto, readPostData, readBatchPostData, EMBEDDED_SCRIPTS,
    downloadStatus, downloadNeedsRefresh, RELOAD_DOWNLOAD_LABEL } = PhotoPocketMediaSources;
  const { start: startProgress, renderBatch } = PhotoPocketDownloadProgress;
  const send = (type, payload = {}) => chrome.runtime.sendMessage({ ...payload, type: `photo-pocket:${type}` });
  let context;
  let mountTimer;

  function make(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function button(label, className, action) {
    const node = make("button", label, className);
    node.type = "button";
    node.addEventListener("click", (event) => {
      if (event.isTrusted) action(event);
    });
    return node;
  }

  function error(task, message) {
    if (context !== task) return;
    render(task, task.view);
    task.panel.hidden = false;
    task.status.textContent = message || t("profileBatchError", "批量任务遇到错误。");
  }

  function createUI(source) {
    const task = {
      source, seen: new Map(), cards: new Map(), cardHosts: new Set(), cardStates: new Map()
    };
    task.toolbar = make("div", "", "photopocket-profile-toolbar");
    const label = source.kind === "saved" ? t("profileDownloadSaved", "↓ 下载收藏夹")
      : source.kind === "reels" ? t("profileDownloadLoadedReels", "↓ 下载已加载 Reels")
        : t("profileDownloadLoadedPhotos", "↓ 下载已加载照片");
    task.primary = button(label, "photopocket-profile-action", () => {
      if (task.view?.status === "paused") runAction(task, () => task.controller.resume());
      else startScan(task, defaults(task), false);
    });
    task.auto = button(source.kind === "profile" ? t("profileDownloadAllPhotos", "↓ 下载全部照片") : t("profileAutoLoadDownload", "自动加载后下载"),
      "photopocket-profile-action photopocket-load-action",
      () => startScan(task, defaults(task), false, allMode(task)));
    task.auto.title = source.kind === "profile"
      ? t("profileAutoTitleProfile", "优先用 Meta 接口读取专业账号，其他情况在当前页自动加载")
      : t("profileAutoTitleOther", "自动下滑收集帖子，加载结束后回到原位置");
    task.config = button(t("profileBatchOptions", "批量选项"), "photopocket-progress-action", () => openOptions(task));
    task.toolbar.append(task.primary, task.auto, task.config);

    task.panel = make("section", "", "photopocket-progress");
    task.panel.setAttribute("aria-label", t("profilePanelAriaLabel", "拾图批量下载"));
    const heading = make("strong", source.kind === "saved" ? t("profileSavedHeading", "拾图 · 收藏夹") : t("profileOwnerHeading", "拾图 · @$1", [source.owner]));
    task.status = make("p");
    task.status.setAttribute("role", "status");
    task.progress = make("progress");
    task.progress.setAttribute("aria-label", t("profileProgressAriaLabel", "已处理的帖子"));
    task.counts = make("p");
    task.mediaProgress = make("progress");
    task.mediaProgress.setAttribute("aria-label", t("profileMediaProgressAriaLabel", "已发现媒体的保存进度"));
    task.mediaPosition = make("p");
    const actions = make("div", "", "photopocket-job-actions");
    task.pause = button(t("actionPause", "暂停"), "photopocket-progress-action", () => runAction(task, () => task.controller.pause()));
    task.resume = button(t("actionResume", "继续"), "photopocket-progress-action", () => runAction(task, () => task.controller.resume()));
    task.retry = button(t("profileRetryFailed", "重试失败"), "photopocket-progress-action", () => {
      task.metaPosts = undefined;
      runAction(task, () => task.controller.retry());
    });
    task.cancel = button(t("actionCancelTask", "取消任务"), "photopocket-progress-action", () => {
      if (task.discovery) {
        task.discovery.cancelled = true;
        render(task, task.view);
      } else runAction(task, () => task.controller.cancel());
    });
    task.close = button(t("actionClose", "关闭"), "photopocket-progress-action", () => { task.panel.hidden = true; });
    task.folder = button(t("openDownloadFolder", "打开下载文件夹"), "photopocket-progress-action", async () => {
      task.folder.disabled = true;
      try {
        const shown = await send("show-downloads");
        task.status.textContent = PhotoPocketReveal.describe(shown);
      } catch {
        error(task, t("revealFailed", "无法打开下载文件夹，可点「下载记录」查看。"));
      } finally {
        task.folder.disabled = false;
      }
    });
    task.folder.hidden = true;
    actions.append(task.folder, task.pause, task.resume, task.retry, task.cancel, task.close);
    task.panel.append(heading, task.status, task.progress, task.mediaPosition, task.mediaProgress, task.counts, actions);
    task.panel.hidden = true;
    document.body.append(task.panel);

    task.controller = PhotoPocketBatch.createController({
      key: source.key, onState: (view) => render(task, view), readEntry: (entry, signal) => readBatchEntry(task, entry, signal)
    });
    task.controller.restore().catch((reason) => error(task, reason.message));
    return task;
  }

  function allMode(task) {
    return task.source.kind === "profile" ? "auto" : "scroll";
  }

  function sameProfile(task) {
    return context === task && batchSource(location.href)?.key === task.source.key;
  }

  function defaults(task) {
    if (task.source.kind === "saved") {
      const title = document.querySelector("main h1, [role='main'] h1")?.textContent.trim();
      return { media: "all", label: title || task.source.collection };
    }
    return { media: task.source.kind === "reels" ? "video" : "photo" };
  }

  function render(task, view) {
    if (view) task.view = view;
    const state = task.view || { status: "idle", cursor: 0, total: 0, totals: {} };
    if (context && context !== task) return;
    const running = state.status === "running";
    const paused = state.status === "paused";
    const busy = Boolean(task.discovery || task.queueing);
    task.primary.disabled = running || busy;
    task.auto.disabled = running || paused || busy;
    task.config.disabled = running || busy;
    task.cancel.disabled = task.discovery?.cancelled === true;
    task.cancel.textContent = task.discovery ? t("profileStopLoading", "停止加载") : t("actionCancelTask", "取消任务");
    if (task.discovery) {
      const { count, cancelled, mode } = task.discovery;
      task.panel.hidden = false;
      task.status.textContent = cancelled ? t("profileStoppingLoad", "正在停止加载…") : [
        mode === "meta" ? t("profileLoadingMeta", "正在通过 Meta 接口加载") : t("profileLoadingScroll", "正在自动下滑加载"),
        t("profileFoundPostsCount", "已找到 $1 条帖子", [count]), task.discoveryNote
      ].filter(Boolean).join(" · ");
      task.progress.hidden = false;
      task.progress.removeAttribute("value");
      task.progress.setAttribute("aria-label", t("profileLoadingAriaLabel", "正在加载主页帖子"));
      task.mediaPosition.hidden = task.mediaProgress.hidden = true;
      task.counts.textContent = "";
      task.pause.hidden = task.resume.hidden = task.retry.hidden = task.close.hidden = task.folder.hidden = true;
      task.cancel.hidden = false;
      return;
    }
    task.pause.hidden = !running;
    task.resume.hidden = !paused;
    task.cancel.hidden = !running && !paused;
    task.retry.hidden = running || paused || !state.failures;
    task.close.hidden = running || paused;
    task.progress.hidden = !state.total;
    task.progress.setAttribute("aria-label", t("profileProgressAriaLabel", "已处理的帖子"));
    task.progress.max = state.total || 1;
    task.progress.value = state.cursor || 0;
    if (state.status === "idle") {
      task.panel.hidden = true;
      return;
    }
    task.panel.hidden = false;
    const labels = {
      running: state.cooldownUntil ? t("batchStatusCooling", "冷却中") : t("batchStatusRunning", "正在处理"),
      paused: t("batchStatusPaused", "已暂停"),
      complete: t("profileStatusComplete", "已处理"),
      cancelled: t("batchStatusCancelled", "已取消")
    };
    const { saved = 0, queued = 0, failed = 0, skipped = 0 } = state.totals;
    const incomplete = state.failures ? ` · ${t("profilePostsNeedRetry", "$1 条帖子需重试", [state.failures])}` : "";
    task.status.textContent = [
      t("profilePostsProgressSentence", "$1 $2 / $3 条帖子。", [labels[state.status] || "", state.cursor, state.total]),
      task.discoveryNote, state.detail
    ].filter(Boolean).join(" ");
    task.folder.hidden = !renderBatch(task.mediaProgress, task.mediaPosition, state.totals);
    task.counts.textContent = t("profileMediaCounters", "已保存 $1 · 下载中 $2 · 文件失败 $3 · 跳过 $4", [saved, queued, failed, skipped]) + incomplete;
  }

  async function runAction(task, action) {
    try {
      await action();
    } catch (reason) {
      error(task, reason.message);
    }
  }

  function* gridLinks(task, main) {
    if (!main) return;
    for (const link of main.querySelectorAll("a[href*='/p/'], a[href*='/reel/'], a[href*='/reels/']")) {
      if (link.closest("aside, header, [role='dialog'], .photopocket-dialog")) continue;
      if (task.source.kind !== "saved" && link.closest("article")) continue;
      if (link.querySelector("img, video")) yield link;
    }
  }

  function rememberGrid(task, main) {
    const links = [];
    for (const link of gridLinks(task, main)) {
      const permalink = link.getAttribute("href");
      const entry = postReference(permalink, location.href);
      if (!entry) continue;
      links.push(permalink);
      const image = link.querySelector("img");
      const labels = [...link.querySelectorAll("svg[aria-label], svg title")].map((icon) =>
        icon.getAttribute("aria-label") || icon.textContent.trim());
      const carousel = labels.some((label) => /carousel|轮播|輪播|相册|相簿|多张|多張/i.test(label));
      const markedVideo = labels.some((label) => /^(?:reel|video|视频|影片|短片)$/i.test(label));
      const item = entry.kind === "post" && !markedVideo && image && readPhoto(image);
      const previous = task.seen.get(entry.code);
      if (!previous || (!previous.preview && item) || (carousel && !previous.carousel)) {
        task.seen.set(entry.code, { permalink, carousel: carousel || previous?.carousel,
          preview: item ? { ...item, author: task.source.owner } : previous?.preview });
      }
    }
    return links;
  }

  async function readGridPost(entry, { signal, onEmbed, batch = false, photosOnly = false } = {}) {
    const embedded = embeddedPost(document.querySelectorAll(EMBEDDED_SCRIPTS), entry.code);
    const captured = batch && pageCarousel(entry.code);
    const expected = Math.max(embedded?.expected || 0, captured?.expected || 0, entry.carousel ? 2 : 1);
    const complete = (data) => data && (data.complete || (photosOnly && data.photosComplete)) && data.expected >= expected;
    if (complete(captured)) return captured;
    if (complete(embedded)) return embedded;
    const read = batch ? readBatchPostData : readPostData;
    const fetched = await read(entry, location.href, { signal, expected, allowEmbed: batch || expected > 1, onEmbed, photosOnly });
    if (complete(fetched)) return fetched;
    const best = [fetched, captured, embedded].filter(Boolean).sort((a, b) => b.items.length - a.items.length)[0];
    return best ? { ...best, expected: Math.max(expected, fetched?.expected || 0), complete: false, photosComplete: false } : null;
  }

  async function readBatchEntry(task, entry, signal) {
    if (entry.provider === "meta") {
      if (!task.metaPosts) {
        const result = await readMetaPosts(task, maxPosts, () => sameProfile(task) && !signal.aborted);
        if (result.reason === "cancelled") return postReport(null);
        if (result.reason === "unconfigured") throw new Error(t("profileMetaUnconfigured", "请在拾图下载设置中重新连接 Meta，再继续此任务。"));
        if (result.reason === "unsupported") throw new Error(t("profileMetaUnsupported", "Meta 当前无法读取这个主页，任务已暂停。"));
        task.metaPosts = result.posts;
      }
      return postReport(task.metaPosts.get(entry.code)?.data);
    }
    const visible = task.seen.get(entry.code);
    const result = await readGridPost({
      ...entry, permalink: visible?.permalink || entry.permalink, carousel: visible?.carousel || entry.carousel
    }, { signal, batch: true, photosOnly: task.view?.options?.media === "photo" });
    return postReport(result, task.view?.options?.media === "video" ? null : visible?.preview);
  }

  function applyCardState(node, state) {
    node.textContent = state.label;
    node.title = state.title;
    node.setAttribute("aria-label", state.label);
    node.disabled = Boolean(state.disabled);
  }

  async function downloadCard(task, entry, link, event) {
    event.preventDefault();
    event.stopPropagation();
    if (context !== task || task.singleBusy) return;
    const state = task.cardStates.get(entry.code) || {};
    const show = (label, title = label, next = "", disabled = false) => {
      const nextState = { label, title, next, disabled };
      task.cardStates.set(entry.code, nextState);
      for (const record of task.cards.values()) {
        if (record.code === entry.code) applyCardState(record.action, nextState);
      }
    };
    if (state.next === "refresh") {
      location.reload();
      return;
    }
    if (downloadNeedsRefresh(chrome.runtime)) {
      show(t("profileRefreshPage", "刷新页面"), RELOAD_DOWNLOAD_LABEL, "refresh");
      return;
    }
    task.singleBusy = true;
    let progress;
    try {
      if (state.next === "authorize") {
        show(t("statusOpening", "正在打开…"), t("profileOpeningMediaSettings", "正在打开媒体授权设置"), "authorize", true);
        const result = await send("media-settings");
        if (result?.ok) show(t("profileRetryAfterGrant", "授权后重试"));
        else show(t("popupMediaAccessBtn", "媒体授权"), t("profileMediaAccessHint", "可在拾图下载设置中授权。"), "authorize");
        return;
      }
      progress = startProgress(t("statusReadingPostPhotos", "正在读取此帖照片…"));
      show(t("profileReading", "正在读取…"), t("profileReadingPostTitle", "正在读取此帖的照片"), "", true);
      const result = await readGridPost({ ...entry, carousel: task.seen.get(entry.code)?.carousel }, {
        onEmbed: () => progress.prepare(t("statusLoadingCarousel", "正在后台加载完整轮播…"))
      });
      if (context !== task) {
        progress.finish(t("profileLeftProfile", "已离开主页。"));
        return;
      }
      const items = (result?.items || []).filter((item) => item.kind === "photo").slice(0, MAX_ITEMS)
        .map((item) => ({ ...item, code: entry.code, author: result.author || task.source.owner, date: result.date, time: result.time }));
      let preview = false;
      if (!items.length && !result?.complete && !result?.unavailableVideo && !result?.items.some((item) => item.kind === "video")) {
        const image = link.querySelector("img");
        const photo = image && readPhoto(image);
        if (photo) {
          preview = true;
          items.push({ ...photo, code: entry.code, author: task.source.owner });
        }
      }
      if (!items.length) {
        progress.finish(t("profileNoPhotosInPost", "此帖未读取到可下载的照片。"));
        show(t("profileNoPhotosShort", "暂无照片"), t("profileNoPhotosInPost", "此帖未读取到可下载的照片。"));
        return;
      }
      const response = await send("download", { items });
      void progress.track(response, items.length, preview ? t("profilePreviewTag", "主页预览图") : result?.complete ? "" : t("profilePartialSavedTag", "仅保存已读取的照片"));
      if (response?.action === "authorize-media") {
        show(t("popupMediaAccessBtn", "媒体授权"), response.error, "authorize");
        return;
      }
      const detail = downloadStatus(response, items.length);
      if (preview && (response?.queued?.[0] || response?.saved?.[0])) {
        show(response.saved?.[0] ? t("profilePreviewSaved", "已保存预览图") : t("profilePreviewSubmitted", "已提交预览图"),
          t("profilePreviewHint", "只读取到主页预览。打开帖子可下载其中的其他照片。"));
      } else if (result && !result.complete && !preview) {
        show(t("profilePartialLabel", "$1 · 部分照片", [detail.replace(/[。.].*$/, "")]),
          t("profilePartialTitle", "$1此帖可能还有照片未能读取。", [detail]));
      } else {
        show(detail.replace(/[。.].*$/, ""), detail);
      }
    } catch (error) {
      progress?.finish(error.message || t("profileSubmitPostError", "无法提交此帖的照片。"));
      if (downloadNeedsRefresh(chrome.runtime, error)) {
        show(t("profileRefreshPage", "刷新页面"), RELOAD_DOWNLOAD_LABEL, "refresh");
      } else {
        show(t("profileDownloadFailedRetry", "下载失败，重试"), error.message || t("profileSubmitPostError", "无法提交此帖的照片。"));
      }
    } finally {
      task.singleBusy = false;
    }
  }

  function mountGridButtons(task, main) {
    const active = new Set();
    const hosts = new Set();
    for (const link of gridLinks(task, main)) {
      const entry = postReference(link.getAttribute("href"), location.href);
      const host = link.parentElement;
      if (!host || entry?.kind !== "post" || !link.querySelector("img")) continue;
      const bounds = link.getBoundingClientRect();
      if (!bounds.width || !bounds.height) continue;
      active.add(link);

      let record = task.cards.get(link);
      if (!record || record.code !== entry.code || record.host !== host || !record.action.isConnected) {
        record?.action.remove();
        const permalink = link.getAttribute("href");
        const action = button(t("profileCardDownload", "↓ 下载此帖"), "photopocket-card-action",
          (event) => downloadCard(task, { ...entry, permalink }, link, event));
        action.setAttribute("aria-label", t("profileCardDownloadAria", "下载此帖照片"));
        action.title = t("profileCardDownloadAria", "下载此帖照片");
        const state = task.cardStates.get(entry.code);
        if (state) applyCardState(action, state);
        link.after(action);
        record = { code: entry.code, host, action };
        task.cards.set(link, record);
      }
      if (getComputedStyle(host).position === "static") host.classList.add("photopocket-card-host");
      if (host.classList.contains("photopocket-card-host")) hosts.add(host);
      const reference = record.action.offsetParent || host;
      const box = reference.getBoundingClientRect();
      record.action.style.left = `${bounds.right - box.left - reference.clientLeft + reference.scrollLeft - 8}px`;
      record.action.style.top = `${bounds.top - box.top - reference.clientTop + reference.scrollTop + 8}px`;
    }
    for (const [link, record] of task.cards) {
      if (!active.has(link)) {
        record.action.remove();
        task.cards.delete(link);
      }
    }
    for (const host of task.cardHosts) {
      if (!hosts.has(host)) host.classList.remove("photopocket-card-host");
    }
    task.cardHosts = hosts;
  }

  function gridViewport(task, main) {
    let node = gridLinks(task, main).next().value?.parentElement || main;
    for (; node && node !== document.body; node = node.parentElement) {
      if (/^(?:auto|scroll)$/.test(getComputedStyle(node).overflowY)
          && node.scrollHeight > node.clientHeight + 4) return node;
    }
    return document.scrollingElement;
  }

  function readMetaPosts(task, limit, running, onCount) {
    return PhotoPocketMetaProfile.collect({
      readPage: (cursor) => send("meta-profile", { key: task.source.key, pageUrl: location.href, cursor }),
      limit, running, onCount
    });
  }

  async function loadProfile(task, scanOptions, discovery) {
    const main = document.querySelector("main, [role='main']");
    const viewport = gridViewport(task, main);
    if (!main || !viewport) throw new Error(t("profileNoGridError", "当前页面没有可加载的帖子网格。"));
    const original = { top: viewport.scrollTop, left: viewport.scrollLeft, behavior: "instant" };
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const onCount = (count) => {
      discovery.count = count;
      render(task, task.view);
    };
    try {
      viewport.scrollTo({ ...original, top: 0 });
      await wait(250);
      return await discoverPosts({
        read: () => listPosts(rememberGrid(task, main), scanOptions),
        advance: () => {
          const before = viewport.scrollTop;
          viewport.scrollTo({ ...original, top: before + Math.max(1, Math.floor(viewport.clientHeight * 0.85)) });
          const bottom = Math.ceil(viewport.scrollTop + viewport.clientHeight) >= viewport.scrollHeight - 4;
          const loading = [...main.querySelectorAll("[aria-busy='true'], [role='progressbar'], svg[aria-label*='loading' i], svg[aria-label*='加载']")]
            .some((node) => !node.closest("header, article, aside, [role='dialog']") && node.getClientRects().length > 0);
          return { bottom, moved: viewport.scrollTop !== before, loading };
        },
        wait,
        running: () => sameProfile(task) && !discovery.cancelled,
        limit: scanOptions.limit,
        onCount
      });
    } finally {
      if (sameProfile(task)) viewport.scrollTo(original);
    }
  }

  async function startScan(task, input, manual, mode = "loaded") {
    if (context !== task || task.discovery || task.queueing || task.view?.status === "running") return;
    const options = normalizeOptions(input);
    if ((options.last && options.last < options.first) || (options.from && options.to && options.to < options.from)) {
      error(task, t("rangeOrderError", "范围结束值须大于或等于起始值。"));
      return;
    }
    task.scanOptions = { ...options, mode, manual };
    task.discoveryNote = "";
    const scanOptions = {
      base: location.href, owner: task.source.owner, limit: options.last,
      acceptReels: task.source.kind === "profile" || options.media !== "photo", allowOtherOwners: task.source.kind === "saved"
    };
    let entries;
    if (mode === "loaded") {
      entries = listPosts([...task.seen.values()].map(({ permalink }) => permalink), scanOptions);
    } else {
      const limit = Math.min(options.last || maxPosts, maxPosts);
      const discovery = { count: 0, cancelled: false, mode: mode === "auto" ? "meta" : "scroll" };
      task.discovery = discovery;
      render(task, task.view);
      let scanError;
      try {
        let result;
        if (mode === "auto") {
          result = await readMetaPosts(task, limit, () => sameProfile(task) && !discovery.cancelled, (count) => {
            discovery.count = count;
            render(task, task.view);
          });
          if (result.reason === "unconfigured" || result.reason === "unsupported") {
            task.discoveryNote = result.reason === "unconfigured"
              ? t("profileMetaNotConnected", "尚未连接 Meta，本次使用网页加载。")
              : t("profileMetaNoData", "Meta 未提供该主页的数据，本次使用网页加载。");
            discovery.mode = "scroll";
            render(task, task.view);
          } else {
            task.metaPosts = result.posts;
            entries = [...result.posts.values()].map(({ entry }) => entry);
            task.discoveryNote = result.reason === "incomplete"
              ? PhotoPocketMetaProfile.incomplete : t("profileMetaSourceNote", "帖子列表来自 Meta 接口。");
          }
        }
        if (discovery.mode === "scroll" && sameProfile(task) && !discovery.cancelled) {
          result = await loadProfile(task, { ...scanOptions, limit }, discovery);
          entries = result.entries;
          if (result.reason === "stalled") task.discoveryNote += ` ${t("profileScrollStalledNote", "等待后续帖子超时，本次处理已找到的帖子。")}`;
        }
        if (discovery.cancelled || result?.reason === "cancelled") {
          scanError = t("profileLoadStoppedCount", "已停止加载 · 找到 $1 条帖子，下载尚未开始。", [discovery.count]);
        }
        if (result?.reason === "limit" && limit < (options.last || Infinity)) {
          task.discoveryNote += ` ${t("profileLimitReachedNote", "本次已达到 $1 条帖子的任务上限。", [limit])}`;
        }
      } catch (reason) {
        scanError = discovery.cancelled ? t("profileLoadStopped", "已停止加载，下载尚未开始。") : reason.message || t("profileAutoLoadFailed", "自动加载失败，请重试。");
      } finally {
        task.discovery = undefined;
      }
      if (!sameProfile(task)) return;
      render(task, task.view);
      if (scanError) {
        error(task, scanError);
        task.progress.hidden = task.mediaProgress.hidden = task.mediaPosition.hidden = true;
        task.counts.textContent = "";
        return;
      }
    }
    if (!entries.length) {
      error(task, [t("profileNoPostsYet", "当前主页还没有可处理的帖子。"), task.discoveryNote].filter(Boolean).join(" "));
      return;
    }
    if (manual) openSelection(task, entriesFrom(entries, options), options);
    else await queuePosts(task, entries, options);
  }

  async function queuePosts(task, entries, options) {
    if (task.queueing) return;
    task.queueing = true;
    render(task, task.view);
    try {
      const queue = entries.map((entry) => task.seen.get(entry.code)?.carousel
        ? { ...entry, carousel: true } : entry);
      await task.controller.start(queue, options);
    } catch (reason) {
      task.queueing = false;
      error(task, reason.message);
      return;
    }
    task.queueing = false;
    render(task, task.view);
  }

  function dialog(task, title) {
    task.dialog?.remove();
    const popup = make("dialog", "", "photopocket-dialog");
    const heading = make("h2", title);
    popup.append(heading);
    popup.addEventListener("close", () => popup.remove(), { once: true });
    task.dialog = popup;
    document.body.append(popup);
    return popup;
  }

  function field(label, control) {
    const node = make("label", "", "photopocket-dialog-field");
    node.append(make("span", label), control);
    return node;
  }

  function select(values, initial) {
    const node = make("select");
    for (const [value, label] of values) {
      const option = make("option", label);
      option.value = value;
      node.append(option);
    }
    node.value = initial;
    return node;
  }

  function input(type, value) {
    const node = make("input");
    node.type = type;
    if (value) node.value = value;
    if (type === "number") {
      node.min = "1";
      node.max = "100000";
    }
    return node;
  }

  function openOptions(task) {
    const options = task.scanOptions || task.view?.options || defaults(task);
    const popup = dialog(task, t("profileOptionsTitle", "主页批量选项"));
    const form = make("form", "", "photopocket-dialog-form");
    const media = select([
      ["photo", t("profileOptPhotosOnly", "只下载照片")],
      ["video", t("profileOptVideosOnly", "只下载视频")],
      ["all", t("mediaAll", "照片和视频")]
    ], options.media);
    const format = select([
      ["files", t("profileOptFiles", "分别保存文件")],
      ["zip", t("profileOptZip", "分批打包 ZIP")]
    ], options.format || "files");
    const modes = [
      ["scroll", t("profileOptModeScroll", "在当前页自动下滑")],
      ["loaded", t("profileOptModeLoaded", "只处理已加载帖子")]
    ];
    if (task.source.kind === "profile") modes.unshift(["auto", t("profileOptModeAuto", "自动判断（优先使用 Meta 接口）")]);
    const load = select(modes, options.mode || allMode(task));
    const first = input("number", options.first || 1);
    const last = input("number", options.last);
    const from = input("date", options.from);
    const to = input("date", options.to);
    const manual = input("checkbox");
    manual.checked = options.manual === true;
    const feedback = make("p", "", "photopocket-dialog-status");
    feedback.setAttribute("role", "status");
    const actions = make("div", "", "photopocket-job-actions");
    const submit = make("button", t("profileOptStart", "开始处理"), "photopocket-progress-action");
    submit.type = "submit";
    actions.append(button(t("actionClose", "关闭"), "photopocket-progress-action", () => popup.close()), submit);
    form.append(
      field(t("profileOptMedia", "媒体"), media),
      field(t("profileOptFormat", "保存方式"), format),
      field(t("profileOptLoadMode", "加载方式"), load),
      field(t("profileOptFromIndex", "从第几条开始"), first),
      field(t("profileOptToIndex", "到第几条结束"), last),
      field(t("profileOptFromDate", "最早发布日期"), from),
      field(t("profileOptToDate", "最晚发布日期"), to),
      field(t("profileOptManual", "加载后手动选择帖子"), manual),
      feedback, actions
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!event.isTrusted) return;
      const config = {
        media: media.value, format: format.value, first: Number(first.value) || 1, last: Number(last.value) || null,
        from: from.value, to: to.value, label: options.label || defaults(task).label
      };
      if ((config.last && config.last < config.first) || (config.to && config.from && config.to < config.from)) {
        feedback.textContent = t("rangeOrderError", "范围结束值须大于或等于起始值。");
        return;
      }
      popup.close();
      startScan(task, config, manual.checked, load.value);
    });
    popup.append(form);
    popup.showModal();
  }

  function openSelection(task, entries, options) {
    const popup = dialog(task, t("profileSelectTitle", "选择要保存的帖子"));
    const list = make("div", "", "photopocket-selection");
    const choices = entries.flatMap((entry, index) => {
      const data = entry.provider === "meta" ? task.metaPosts?.get(entry.code)?.data : null;
      const date = data ? publicationDate(data) : "";
      if (dateMatch(date, options) === "skip") return [];
      const check = input("checkbox");
      const title = [t("profileItemIndex", "第 $1 条", [index + options.first]), date, entry.code].filter(Boolean).join(" · ");
      const row = field(title, check);
      const url = data?.items.find((item) => item.kind === "photo")?.url || task.seen.get(entry.code)?.preview?.url;
      if (url) {
        const image = make("img");
        image.loading = "lazy";
        image.alt = "";
        image.src = url;
        row.prepend(image);
      }
      list.append(row);
      return [{ check, entry }];
    });
    const actions = make("div", "", "photopocket-job-actions");
    const feedback = make("p", "", "photopocket-dialog-status");
    feedback.setAttribute("role", "status");
    if (!choices.length) feedback.textContent = t("profileNoPostsInDateRange", "所选日期内没有可处理的帖子。");
    actions.append(button(t("popupSelectAll", "全选"), "photopocket-progress-action", () => choices.forEach(({ check }) => { check.checked = true; })),
      button(t("actionClose", "关闭"), "photopocket-progress-action", () => popup.close()),
      button(t("profileDownloadSelectedPosts", "下载所选帖子"), "photopocket-progress-action", () => {
        const selected = choices.filter(({ check }) => check.checked).map(({ entry }) => entry);
        if (!selected.length) {
          feedback.textContent = t("profileSelectAtLeastOne", "请至少选择一条帖子。");
          return;
        }
        popup.close();
        queuePosts(task, selected, { ...options, first: 1, last: null });
      }));
    popup.append(list, feedback, actions);
    popup.showModal();
  }

  function removeContext() {
    if (!context) return;
    context.controller.dispose();
    for (const { action } of context.cards.values()) action.remove();
    for (const host of context.cardHosts) host.classList.remove("photopocket-card-host");
    context.toolbar.remove();
    context.panel.remove();
    context.dialog?.remove();
    context = undefined;
  }

  function refreshEntry() {
    const source = batchSource(location.href);
    if (context?.source.key !== source?.key) removeContext();
    const main = source && document.querySelector("main, [role='main']");
    const header = main?.querySelector("header, [role='banner']");
    if (!main || (!header && !main.querySelector("a[href*='/p/'], a[href*='/reel/'], a[href*='/reels/']"))) return;
    context ||= createUI(source);
    if (header) {
      if (header.nextElementSibling !== context.toolbar) header.after(context.toolbar);
    } else if (main.firstElementChild !== context.toolbar) {
      main.prepend(context.toolbar);
    }
    rememberGrid(context, main);
    mountGridButtons(context, main);
  }

  function scheduleRefresh() {
    if (mountTimer !== undefined) return;
    mountTimer = setTimeout(() => {
      mountTimer = undefined;
      refreshEntry();
    }, 220);
  }
  new MutationObserver(scheduleRefresh).observe(document.body, {
    childList: true, subtree: true, attributes: true, attributeFilter: ["href"]
  });
  window.addEventListener("resize", scheduleRefresh);
  window.addEventListener("popstate", refreshEntry);
  window.addEventListener("pagehide", removeContext);
  refreshEntry();
})();
