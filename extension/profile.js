(() => {
  const { listPosts, postReport } = PhotoPocketProfileJob;
  const { batchSource, normalizeOptions, entriesFrom } = PhotoPocketJob;
  const { MAX_ITEMS, postReference } = PhotoPocketMedia;
  const { embeddedPost, readPhoto, readPostData, EMBEDDED_SCRIPTS,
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
    task.status.textContent = message || "批量任务遇到错误。";
  }

  function createUI(source) {
    const task = {
      source, seen: new Map(), cards: new Map(), cardHosts: new Set(), cardStates: new Map()
    };
    task.toolbar = make("div", "", "photopocket-profile-toolbar");
    const label = source.kind === "saved" ? "↓ 下载收藏夹" : source.kind === "reels" ? "↓ 下载已加载 Reels" : "↓ 下载已加载照片";
    task.primary = button(label, "photopocket-profile-action", () => {
      if (task.view?.status === "paused") runAction(task, () => task.controller.resume());
      else startScan(task, defaults(task), false);
    });
    task.config = button("批量选项", "photopocket-progress-action", () => openOptions(task));
    task.toolbar.append(task.primary, task.config);

    task.panel = make("section", "", "photopocket-progress");
    task.panel.setAttribute("aria-label", "拾图批量下载");
    const heading = make("strong", source.kind === "saved" ? "拾图 · 收藏夹" : `拾图 · @${source.owner}`);
    task.status = make("p");
    task.status.setAttribute("role", "status");
    task.progress = make("progress");
    task.progress.setAttribute("aria-label", "已处理的帖子");
    task.counts = make("p");
    task.mediaProgress = make("progress");
    task.mediaProgress.setAttribute("aria-label", "已发现媒体的保存进度");
    task.mediaPosition = make("p");
    const actions = make("div", "", "photopocket-job-actions");
    task.pause = button("暂停", "photopocket-progress-action", () => runAction(task, () => task.controller.pause()));
    task.resume = button("继续", "photopocket-progress-action", () => runAction(task, () => task.controller.resume()));
    task.retry = button("重试失败", "photopocket-progress-action", () => runAction(task, () => task.controller.retry()));
    task.cancel = button("取消任务", "photopocket-progress-action", () => runAction(task, () => task.controller.cancel()));
    task.close = button("关闭", "photopocket-progress-action", () => { task.panel.hidden = true; });
    actions.append(task.pause, task.resume, task.retry, task.cancel, task.close);
    task.panel.append(heading, task.status, task.progress, task.mediaPosition, task.mediaProgress, task.counts, actions);
    task.panel.hidden = true;
    document.body.append(task.panel);

    task.controller = PhotoPocketBatch.createController({
      key: source.key, onState: (view) => render(task, view), readEntry: (entry, signal) => readBatchEntry(task, entry, signal)
    });
    task.controller.restore().catch((reason) => error(task, reason.message));
    return task;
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
    task.primary.disabled = running;
    task.config.disabled = running;
    task.pause.hidden = !running;
    task.resume.hidden = !paused;
    task.cancel.hidden = !running && !paused;
    task.retry.hidden = running || paused || !state.failures;
    task.close.hidden = running || paused;
    task.progress.hidden = !state.total;
    task.progress.max = state.total || 1;
    task.progress.value = state.cursor || 0;
    if (state.status === "idle") {
      task.panel.hidden = true;
      return;
    }
    task.panel.hidden = false;
    const labels = { running: "正在处理", paused: "已暂停", complete: "已处理", cancelled: "已取消" };
    const { saved = 0, queued = 0, failed = 0, skipped = 0 } = state.totals;
    const incomplete = state.failures ? ` · ${state.failures} 条需重试` : "";
    task.status.textContent = `${labels[state.status] || ""} ${state.cursor} / ${state.total} 条帖子${state.detail ? `。 ${state.detail}` : ""}`;
    renderBatch(task.mediaProgress, task.mediaPosition, state.totals);
    task.counts.textContent = `已保存 ${saved} · 下载中 ${queued} · 失败 ${failed} · 跳过 ${skipped}${incomplete}`;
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
    for (const link of gridLinks(task, main)) {
      const permalink = link.getAttribute("href");
      const entry = postReference(permalink, location.href);
      if (!entry) continue;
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
  }

  async function readGridPost(entry, { signal, onEmbed } = {}) {
    const present = embeddedPost(document.querySelectorAll(EMBEDDED_SCRIPTS), entry.code);
    const expected = Math.max(present?.expected || 0, entry.carousel ? 2 : 1);
    if (present?.complete && present.expected >= expected) return present;
    const fetched = await readPostData(entry, location.href, { signal, expected, allowEmbed: expected > 1, onEmbed });
    if (fetched?.complete || !present || fetched?.items.length > present.items.length) return fetched;
    return { ...present, expected: Math.max(expected, fetched?.expected || 0), complete: false };
  }

  async function readBatchEntry(task, entry, signal) {
    const visible = task.seen.get(entry.code);
    const result = await readGridPost({ ...entry, permalink: visible?.permalink, carousel: visible?.carousel }, { signal });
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
      show("刷新页面", RELOAD_DOWNLOAD_LABEL, "refresh");
      return;
    }
    task.singleBusy = true;
    let progress;
    try {
      if (state.next === "authorize") {
        show("正在打开…", "正在打开媒体授权设置", "authorize", true);
        const result = await send("media-settings");
        if (result?.ok) show("授权后重试");
        else show("媒体授权", "可在拾图下载设置中授权。", "authorize");
        return;
      }
      progress = startProgress("正在读取此帖照片…");
      show("正在读取…", "正在读取此帖的照片", "", true);
      const result = await readGridPost({ ...entry, carousel: task.seen.get(entry.code)?.carousel }, {
        onEmbed: () => progress.prepare("正在后台加载完整轮播…")
      });
      if (context !== task) {
        progress.finish("已离开主页。");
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
        progress.finish("此帖未读取到可下载的照片。");
        show("暂无照片", "此帖未读取到可下载的照片。");
        return;
      }
      const response = await send("download", { items });
      void progress.track(response, items.length, preview ? "主页预览图" : result?.complete ? "" : "仅保存已读取的照片");
      if (response?.action === "authorize-media") {
        show("媒体授权", response.error, "authorize");
        return;
      }
      const detail = downloadStatus(response, items.length);
      if (preview && (response?.queued?.[0] || response?.saved?.[0])) {
        show(response.saved?.[0] ? "已保存预览图" : "已提交预览图", "只读取到主页预览。打开帖子可下载其中的其他照片。");
      } else if (result && !result.complete && !preview) {
        show(`${detail.replace(/[。].*$/, "")} · 部分照片`, `${detail}此帖可能还有照片未能读取。`);
      } else {
        show(detail.replace(/[。].*$/, ""), detail);
      }
    } catch (error) {
      progress?.finish(error.message || "无法提交此帖的照片。");
      if (downloadNeedsRefresh(chrome.runtime, error)) {
        show("刷新页面", RELOAD_DOWNLOAD_LABEL, "refresh");
      } else {
        show("下载失败，重试", error.message || "无法提交此帖的照片。");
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
        const action = button("↓ 下载此帖", "photopocket-card-action",
          (event) => downloadCard(task, { ...entry, permalink }, link, event));
        action.setAttribute("aria-label", "下载此帖照片");
        action.title = "下载此帖照片";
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

  async function startScan(task, input, manual) {
    if (context !== task || task.view?.status === "running") return;
    const options = normalizeOptions(input);
    if ((options.last && options.last < options.first) || (options.from && options.to && options.to < options.from)) {
      error(task, "范围结束值须大于或等于起始值。");
      return;
    }
    task.scanOptions = options;
    const entries = listPosts([...task.seen.values()].map(({ permalink }) => permalink), {
      base: location.href, owner: task.source.owner, limit: options.last,
      acceptReels: options.media !== "photo", allowOtherOwners: task.source.kind === "saved"
    });
    if (!entries.length) {
      error(task, "当前主页还没有加载可处理的帖子。");
      return;
    }
    if (manual) openSelection(task, entriesFrom(entries, options), options);
    else await runAction(task, () => task.controller.start(entries, options));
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
    const popup = dialog(task, "主页批量选项");
    const form = make("form", "", "photopocket-dialog-form");
    const media = select([["photo", "只下载照片"], ["video", "只下载视频"], ["all", "照片和视频"]], options.media);
    const format = select([["files", "分别保存文件"], ["zip", "分批打包 ZIP"]], options.format || "files");
    const first = input("number", options.first || 1);
    const last = input("number", options.last);
    const from = input("date", options.from);
    const to = input("date", options.to);
    const manual = input("checkbox");
    const feedback = make("p", "", "photopocket-dialog-status");
    feedback.setAttribute("role", "status");
    const actions = make("div", "", "photopocket-job-actions");
    const submit = make("button", "处理已加载帖子", "photopocket-progress-action");
    submit.type = "submit";
    actions.append(button("关闭", "photopocket-progress-action", () => popup.close()), submit);
    form.append(field("媒体", media), field("保存方式", format), field("从第几条开始", first),
      field("到第几条结束", last), field("最早日期", from), field("最晚日期", to),
      field("手动选择已加载帖子", manual), feedback, actions);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!event.isTrusted) return;
      const config = {
        media: media.value, format: format.value, first: Number(first.value) || 1, last: Number(last.value) || null,
        from: from.value, to: to.value, label: options.label || defaults(task).label
      };
      if ((config.last && config.last < config.first) || (config.to && config.from && config.to < config.from)) {
        feedback.textContent = "范围结束值须大于或等于起始值。";
        return;
      }
      popup.close();
      startScan(task, config, manual.checked);
    });
    popup.append(form);
    popup.showModal();
  }

  function openSelection(task, entries, options) {
    const popup = dialog(task, "选择要保存的帖子");
    const list = make("div", "", "photopocket-selection");
    const checks = entries.map((entry, index) => {
      const check = input("checkbox");
      const row = field(`第 ${index + options.first} 条 · ${entry.code}`, check);
      const url = task.seen.get(entry.code)?.preview?.url;
      if (url) {
        const image = make("img");
        image.loading = "lazy";
        image.alt = "";
        image.src = url;
        row.prepend(image);
      }
      list.append(row);
      return check;
    });
    const actions = make("div", "", "photopocket-job-actions");
    const feedback = make("p", "", "photopocket-dialog-status");
    feedback.setAttribute("role", "status");
    actions.append(button("全选", "photopocket-progress-action", () => checks.forEach((check) => { check.checked = true; })),
      button("关闭", "photopocket-progress-action", () => popup.close()),
      button("下载所选帖子", "photopocket-progress-action", () => {
        const selected = entries.filter((_, index) => checks[index].checked);
        if (!selected.length) {
          feedback.textContent = "请至少选择一条帖子。";
          return;
        }
        popup.close();
        runAction(task, () => task.controller.start(selected, { ...options, first: 1, last: null }));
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
