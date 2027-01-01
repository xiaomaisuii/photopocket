globalThis.PhotoPocketJob = (() => {
  const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));
  const { instagramPage, postReference } = PhotoPocketMedia;
  const { profileName } = PhotoPocketProfileJob;
  const codePattern = /^[A-Za-z0-9_-]{1,64}$/;

  function batchSource(value) {
    const url = instagramPage(value);
    if (!url) return null;
    const parts = url.pathname.split("/").filter(Boolean);
    const owner = parts[0] && profileName(new URL(`/${parts[0]}/`, url.origin).href);
    if (!owner) return null;
    if (parts.length === 1) return { key: `profile:${owner}`, owner, kind: "profile" };
    if (parts.length === 2 && parts[1] === "reels") {
      return { key: `profile:${owner}:reels`, owner, kind: "reels" };
    }
    if (parts[1] === "saved" && parts.length <= 4 && parts.slice(2).every((part) => codePattern.test(part))) {
      const collection = parts.at(3) || parts.at(2) || "all";
      return { key: `saved:${owner}:${collection}`, owner, kind: "saved", collection };
    }
    return null;
  }

  function cleanDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : "";
  }

  function normalizeOptions(value = {}) {
    const limit = (number) => Number.isInteger(number) && number > 0 && number <= 100000 ? number : null;
    const label = typeof value.label === "string"
      ? value.label.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").slice(0, 50).replace(/[. ]+$/, "")
      : "";
    return {
      first: limit(value.first) || 1,
      last: limit(value.last),
      from: cleanDate(value.from),
      to: cleanDate(value.to),
      media: ["photo", "video"].includes(value.media) ? value.media : "all",
      format: value.format === "zip" ? "zip" : "files",
      label
    };
  }

  function entryKey(entry) {
    return `${entry.kind}:${entry.code}`;
  }

  function entriesFrom(raw, options, cap = 20000) {
    const unique = new Map();
    for (const entry of raw.slice(0, cap * 2)) {
      if (typeof entry?.code !== "string" || !codePattern.test(entry.code) || !["post", "reel"].includes(entry.kind)) continue;
      if (!unique.has(entry.code)) {
        const queued = { code: entry.code, kind: entry.kind };
        if (entry.provider === "meta") {
          queued.provider = "meta";
        } else {
          const url = instagramPage(entry.permalink, "https://www.instagram.com/");
          const reference = postReference(url?.href);
          if (reference?.code === entry.code && reference.kind === entry.kind) queued.permalink = url.pathname;
          if (entry.carousel === true && entry.kind === "post") queued.carousel = true;
        }
        unique.set(entry.code, queued);
      }
      if (unique.size >= cap) break;
    }
    return [...unique.values()].slice(options.first - 1, options.last || undefined);
  }

  function publicationDate({ time, date = "" }, timeZone) {
    if (typeof time !== "string" || !Number.isFinite(Date.parse(time))) return cleanDate(date);
    const parts = new Intl.DateTimeFormat("en-CA", {
      year: "numeric", month: "2-digit", day: "2-digit", timeZone
    }).formatToParts(new Date(time));
    const calendar = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    return cleanDate(`${calendar.year}-${calendar.month}-${calendar.day}`);
  }

  function dateMatch(value, options) {
    if (!options.from && !options.to) return "match";
    const date = cleanDate(value);
    if (!date) return "unknown";
    return ((options.from && date < options.from) || (options.to && date > options.to)) ? "skip" : "match";
  }

  function cooldownMessage(until, status) {
    const locale = typeof chrome !== "undefined" && typeof chrome?.i18n?.getUILanguage === "function"
      ? chrome.i18n.getUILanguage() : "zh-CN";
    const time = new Date(until).toLocaleString(locale, {
      month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false
    });
    return status === "running"
      ? t("jobCooldownRunning", "Instagram 限流（429），预计在 $1 自动继续。", [time])
      : t("jobCooldownPaused", "Instagram 限流（429），请在 $1 后点「继续」。", [time]);
  }

  function batchSnapshot(job) {
    const records = Object.values(job?.records || {});
    const pending = records.reduce((sum, record) => sum + (record.pending?.length || 0), 0);
    const failed = records.reduce((sum, record) => sum + (record.failed || 0), 0);
    const staged = (job?.archive || []).reduce((sum, row) => sum + row.files.length, 0);
    const failures = records.filter((record) => record.failed || record.incomplete).length;
    const status = job?.status || "idle";
    const cooldownUntil = job?.cooldownUntil;
    const cooling = (status === "running" || status === "paused") && cooldownUntil > Date.now();
    return {
      status,
      cursor: job?.cursor || 0,
      total: job?.total || 0,
      options: job?.options,
      totals: { saved: job?.saved || 0, queued: pending, failed, skipped: job?.skipped || 0, ...(staged ? { staged } : {}) },
      failures,
      detail: cooling ? cooldownMessage(cooldownUntil, status) : job?.detail || "",
      ...(cooldownUntil && (cooling || status === "running") ? { cooldownUntil } : {})
    };
  }

  return { batchSource, normalizeOptions, entriesFrom, publicationDate, dateMatch, entryKey, batchSnapshot };
})();
