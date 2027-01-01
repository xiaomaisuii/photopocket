globalThis.PhotoPocketJobStore = (() => {
  const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));
  const { MAX_ITEMS, mediaUrl } = PhotoPocketMedia;
  const { normalizeOptions, entriesFrom, publicationDate, dateMatch, entryKey, batchSnapshot } = PhotoPocketJob;
  const statePrefix = "photopocket-job:";
  const locks = new Map();
  const leaseDuration = 45000;
  const websiteCooldownKey = "photopocket-instagram-cooldown";
  const automaticCooldowns = 2;

  async function locked(key, action) {
    const previous = locks.get(key) || Promise.resolve();
    const next = previous.catch(() => {}).then(action);
    locks.set(key, next);
    try {
      return await next;
    } finally {
      if (locks.get(key) === next) locks.delete(key);
    }
  }

  async function websiteCooldown(storage, entry) {
    if (!entry || entry.provider === "meta") return 0;
    const { [websiteCooldownKey]: until } = await storage.get([websiteCooldownKey]);
    return Number.isFinite(until) ? until : 0;
  }

  async function registerRateLimit(storage, job, retryAt) {
    job.rateLimits = Math.min((job.rateLimits || 0) + 1, automaticCooldowns + 1);
    const now = Date.now();
    const fallback = 60000 * 2 ** (job.rateLimits - 1);
    const until = Number.isFinite(retryAt) && retryAt >= now && retryAt <= 8640000000000000
      ? Math.max(retryAt, now + 1000) : now + fallback;
    await locked(websiteCooldownKey, async () => {
      const { [websiteCooldownKey]: current } = await storage.get([websiteCooldownKey]);
      job.cooldownUntil = Math.max(until, Number.isFinite(current) ? current : 0);
      await storage.set({ [websiteCooldownKey]: job.cooldownUntil });
    });
    if (job.rateLimits > automaticCooldowns) {
      job.status = "paused";
      job.lease = null;
      job.detail = t("jobRepeatedRateLimit", "Instagram 多次限流（429）。冷却已结束，可以点「继续」。");
    }
  }

  function sameOwner(job, owner) {
    return job.lease?.tabId === owner.tabId && job.lease?.nonce === owner.nonce;
  }

  function setLease(job, owner) {
    job.lease = { ...owner, until: Date.now() + leaseDuration };
  }

  async function releaseAbandoned(job, owner) {
    if (job.status !== "running" || sameOwner(job, owner)) return false;
    const lease = job.lease;
    const replaced = lease?.tabId === owner.tabId && lease.documentId !== owner.documentId;
    const alive = lease && lease.until > Date.now() && !replaced
      && await chrome.tabs.get(lease.tabId).catch(() => null);
    if (alive) return false;
    job.status = "paused";
    job.lease = null;
    job.detail = t("jobRecovered", "任务已恢复，可以从上次的进度继续。");
    return true;
  }

  function getRecord(job, entry) {
    const key = entryKey(entry);
    return job.records[key] ||= { entry, done: [], pending: [], failed: 0, incomplete: false };
  }

  function discardCompleteRecords(job) {
    for (const [key, record] of Object.entries(job.records)) {
      if (!record.pending.length && !record.failed && !record.incomplete && !record.staged) delete job.records[key];
    }
  }

  async function updateDownloads(job) {
    const ids = new Set(Object.values(job.records).flatMap((r) => r.pending.map((file) => file.id)));
    if (!ids.size) return false;
    const states = new Map();
    const list = [...ids];
    for (let offset = 0; offset < list.length; offset += 25) {
      await Promise.all(list.slice(offset, offset + 25).map(async (id) => {
        const found = await chrome.downloads.search({ id }).catch(() => null);
        if (found) states.set(id, found[0]?.state || "interrupted");
      }));
    }

    let changed = false;
    for (const record of Object.values(job.records)) {
      const remaining = [];
      for (const file of record.pending) {
        const state = states.get(file.id);
        if (state === "complete") {
          job.saved++;
          record.done.push(file.key);
          changed = true;
        } else if (state === "interrupted") {
          record.failed++;
          changed = true;
        } else {
          remaining.push(file);
        }
      }
      record.pending = remaining;
    }
    discardCompleteRecords(job);
    return changed;
  }

  function collectAssets(job, entry, report, record) {
    const keyOf = (item) => {
      const asset = mediaUrl(item?.url);
      return asset ? `${asset.kind}:${asset.filename}` : "";
    };
    const existing = new Set([...record.done, ...record.pending.map((file) => file.key)]);
    const unique = new Set();
    const items = Array.isArray(report.photos) ? report.photos.slice(0, MAX_ITEMS) : [];
    return items.flatMap((item, index) => {
      const asset = mediaUrl(item?.url);
      const key = keyOf(item);
      if (!asset || !key || existing.has(key) || unique.has(key)
          || (job.options.media !== "all" && job.options.media !== asset.kind)) return [];
      unique.add(key);
      return [{ key, item: {
        url: asset.href,
        code: entry.code,
        index: Number.isSafeInteger(item.index) && item.index > 0 && item.index <= MAX_ITEMS ? item.index : index + 1,
        kind: asset.kind,
        date: report.date || item.date,
        author: item.author || report.author,
        time: item.time,
        mediaId: item.mediaId
      } }];
    });
  }

  async function submit(job, rows, save, profile) {
    const entries = rows.flatMap((row) => row.files.map((file) => ({ ...file, entry: row.entry })));
    if (!entries.length) return;
    const result = await save(entries.map((file) => file.item), {
      format: job.options.format,
      profile,
      settings: job.settings,
      archiveName: job.options.label || profile || "Instagram"
    }).catch(() => ({ error: t("jobSaveRequestFailed", "保存请求失败，可以重试。") }));
    entries.forEach((file, index) => {
      const record = getRecord(job, file.entry);
      const id = result.ids?.[index];
      if (result.saved?.[index] === true) {
        job.saved++;
        record.done.push(file.key);
      } else if (Number.isInteger(id)) {
        record.pending.push({ id, key: file.key });
      } else {
        record.failed++;
      }
      record.staged = false;
    });
    if (result.error) job.detail = result.error;
  }

  async function finishEntry(job, report, queue, save, profile) {
    const entry = queue[job.cursor];
    if (!entry || report.code !== entry.code || report.kind !== entry.kind) return false;
    const record = getRecord(job, entry);
    const photoOnly = job.options.media === "photo";
    const photosComplete = photoOnly && report.photosComplete === true;
    const noPhotos = photosComplete && Array.isArray(report.photos)
      && !report.photos.some((item) => mediaUrl(item?.url)?.kind === "photo");
    const date = noPhotos ? "skip" : dateMatch(publicationDate(report), job.options);
    record.failed = 0;
    const missingMedia = (report.incomplete === true && !photosComplete) || (!photoOnly && report.unavailableVideo === true);
    record.incomplete = (date === "match" && missingMedia) || date === "unknown";
    if (date === "unknown") job.detail = t("jobPostDateUnknown", "帖子 $1 的发布日期未能读取，可重试。", [entry.code]);
    else if (date === "match" && report.unreadable) job.detail = t("jobPostUnreadable", "未能读取帖子 $1 的可下载媒体，可重试。", [entry.code]);
    else if (date === "match" && report.preview === true) job.detail = t("jobPostPreviewOnly", "帖子 $1 只读到了主页预览图。", [entry.code]);
    else if (record.incomplete) {
      job.detail = report.unavailableVideo
        ? t("jobPostUnavailableVideo", "帖子 $1 有视频未提供可直接保存的文件地址。", [entry.code])
        : t("jobPostIncompleteCarousel", "帖子 $1 的轮播未能完整读取，可重试。", [entry.code]);
    }
    const files = date === "match" ? collectAssets(job, entry, report, record) : [];
    if (date === "skip" || (!record.incomplete && !files.length && !record.done.length && !record.pending.length)) job.skipped++;

    if (job.options.format === "zip") {
      if (files.length) {
        record.staged = true;
        job.archive.push({ entry, files });
      }
      if (job.archive.length && (job.archive.length >= 5
          || job.archive.reduce((sum, row) => sum + row.files.length, 0) >= 20
          || job.cursor === queue.length - 1)) {
        await submit(job, job.archive, save, profile);
        job.archive = [];
      }
    } else if (files.length) {
      await submit(job, [{ entry, files }], save, profile);
    }
    job.cursor++;
    if (job.cursor >= queue.length) {
      job.status = "complete";
      job.lease = null;
    }
    discardCompleteRecords(job);
    return true;
  }

  async function handle(message, owner, source, save) {
    const key = source.key;
    const stateKey = statePrefix + key;
    const queueKey = stateKey + ":entries";
    return locked(key, async () => {
      const storage = chrome.storage.local;
      const stored = await storage.get([stateKey, queueKey, "downloadSettings"]);
      const job = stored[stateKey];
      let queue = stored[queueKey] || [];
      if (job) {
        const abandoned = await releaseAbandoned(job, owner);
        if (abandoned) await storage.set({ [stateKey]: job });
      }
      const { action } = message;
      if (action === "start") {
        if (job?.status === "running") return { view: batchSnapshot(job), accepted: false };
        const options = normalizeOptions(message.options);
        if ((options.last && options.last < options.first) || (options.from && options.to && options.to < options.from)) {
          return { view: batchSnapshot(job), accepted: false, error: t("rangeOrderError", "范围结束值须大于或等于起始值。") };
        }
        const raw = Array.isArray(message.entries) ? message.entries : [];
        const max = source.kind === "links" ? 1000 : 20000;
        queue = entriesFrom(raw, options, max + 1);
        if (queue.length > max) return { view: batchSnapshot(job), accepted: false, error: t("jobMaxPostsError", "每个任务最多处理 $1 条帖子，请缩小范围。", [max]) };
        if (!queue.length) return { view: batchSnapshot(job), accepted: false, error: t("jobEmptyRangeError", "所选范围内没有可处理的帖子。") };
        const initial = {
          status: "running", cursor: 0, total: queue.length, saved: 0, skipped: 0,
          options, settings: stored.downloadSettings || {}, records: {}, archive: [], detail: ""
        };
        setLease(initial, owner);
        await storage.set({ [stateKey]: initial, [queueKey]: queue });
        return { view: batchSnapshot(initial), accepted: true };
      }

      if (!job) return { view: batchSnapshot(null), accepted: false };
      let changed = false;
      let accepted = false;
      let entry;
      if (["status", "retry", "next"].includes(action)) changed = await updateDownloads(job);
      if (action === "claim" && job.status === "paused") {
        const cooldownUntil = await websiteCooldown(storage, queue[job.cursor]);
        if (cooldownUntil > Date.now()) {
          const view = batchSnapshot({ ...job, cooldownUntil });
          return { view, accepted: false, error: view.detail };
        }
        job.status = "running";
        job.detail = "";
        setLease(job, owner);
        changed = accepted = true;
      } else if (action === "retry" && ["complete", "cancelled"].includes(job.status)) {
        queue = Object.values(job.records).filter((record) => record.failed || record.incomplete).map((record) => record.entry);
        if (queue.length) {
          job.cursor = 0;
          job.total = queue.length;
          job.status = "running";
          job.detail = "";
          setLease(job, owner);
          changed = accepted = true;
        }
      } else if (["pause", "yield", "cancel"].includes(action) && ["running", "paused"].includes(job.status)) {
        if (action !== "yield" || sameOwner(job, owner)) {
          job.status = action === "cancel" ? "cancelled" : "paused";
          job.lease = null;
          job.detail = action === "cancel" ? t("jobCancelledDetail", "已取消剩余任务。已提交的下载仍由 Chrome 处理。")
            : action === "yield" && typeof message.detail === "string" ? message.detail.slice(0, 200) : "";
          if (action === "cancel" && job.archive.length) {
            for (const row of job.archive) {
              const record = getRecord(job, row.entry);
              record.staged = false;
              record.incomplete = true;
            }
            job.archive = [];
          }
          changed = accepted = true;
        }
      } else if (job.status === "running" && sameOwner(job, owner)) {
        if (action === "next") {
          const candidate = queue[job.cursor];
          const cooldownUntil = await websiteCooldown(storage, candidate);
          if (cooldownUntil > Date.now()) {
            job.cooldownUntil = cooldownUntil;
            setLease(job, owner);
          } else {
            delete job.cooldownUntil;
            entry = candidate;
            if (entry) setLease(job, owner);
            else {
              job.status = "complete";
              job.lease = null;
            }
          }
          changed = accepted = true;
        } else if (action === "rate-limit" && queue[job.cursor] && queue[job.cursor].provider !== "meta") {
          await registerRateLimit(storage, job, message.retryAt);
          if (job.status === "running") setLease(job, owner);
          changed = accepted = true;
        } else if (action === "renew") {
          setLease(job, owner);
          changed = accepted = true;
        } else if (action === "record" && message.report) {
          const profile = job.options.label || source.owner || "";
          if (await finishEntry(job, message.report, queue, save, profile)) {
            delete job.rateLimits;
            if (job.status === "running") setLease(job, owner);
            changed = accepted = true;
          }
        }
      }

      if (changed) {
        await storage.set(action === "retry" && accepted ? { [stateKey]: job, [queueKey]: queue } : { [stateKey]: job });
      }
      return { view: batchSnapshot(job), accepted, entry };
    });
  }

  return { handle };
})();
