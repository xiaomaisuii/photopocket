importScripts("i18n.js", "media.js", "profile-job.js", "job-state.js", "meta-profile.js", "job-store.js", "archive.js", "output.js", "reveal.js");
const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));

const { MAX_ITEMS, instagramPage } = PhotoPocketMedia;
const { batchSource } = PhotoPocketJob;

async function queuePhotos(items, { format = "files", profile = "", archiveName = "" } = {}) {
  const { downloadSettings } = await chrome.storage.local.get("downloadSettings").catch(() => ({}));
  return PhotoPocketOutput.save(items, { format, profile, archiveName, settings: downloadSettings || {} });
}

async function transferStates(ids) {
  const states = {};
  const unique = [...new Set(ids.filter((id) => Number.isSafeInteger(id) && id >= 0))];
  for (let offset = 0; offset < unique.length; offset += 25) {
    await Promise.all(unique.slice(offset, offset + 25).map(async (id) => {
      const [item] = await chrome.downloads.search({ id });
      states[id] = item?.byExtensionId === chrome.runtime.id
        ? {
            state: item.state,
            bytesReceived: item.bytesReceived,
            totalBytes: item.totalBytes,
            ...(item.state === "complete" && item.filename ? { filename: item.filename } : {})
          }
        : { state: "interrupted" };
    }));
  }
  return states;
}

function currentInstagramPage(sender, page, message) {
  if (!page) return null;
  const route = instagramPage(message.pageUrl);
  // A controller leaving a profile may release only its own existing job.
  if (message.type === "photo-pocket:batch" && message.action === "yield"
      && route?.origin === page.origin) return route;

  // Chrome keeps sender.url at the document's initial URL after same-document navigation.
  if (sender.tab.url) {
    const current = instagramPage(sender.tab.url);
    return current?.origin === page.origin ? current : null;
  }
  return route?.origin === page.origin ? route : page;
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || typeof message?.type !== "string") return;
  const extensionPopup = sender.url === chrome.runtime.getURL("popup.html");
  const page = sender.frameId === 0 && sender.tab && instagramPage(sender.url);
  const dashboard = sender.tab && sender.url === chrome.runtime.getURL("batch.html");
  const current = currentInstagramPage(sender, page, message);
  const source = dashboard ? { key: "links", kind: "links" } : current && batchSource(current.href);
  if (message.type === "photo-pocket:media-settings" && (extensionPopup || page)) {
    chrome.tabs.create({ url: chrome.runtime.getURL("options.html#media-access-title") })
      .then(() => respond({ ok: true }), () => respond({ ok: false }));
    return true;
  }
  if (message.type === "photo-pocket:download" && (extensionPopup || page || dashboard)) {
    if (!Array.isArray(message.items) || message.items.length > MAX_ITEMS) return;
    queuePhotos(message.items, {
      format: message.format === "zip" ? "zip" : "files",
      profile: message.profileBatch === true && source ? source.owner : "",
      archiveName: typeof message.archiveName === "string" ? message.archiveName : ""
    }).then(respond, () => respond({ queued: [], saved: [], error: t("bgDownloadError", "下载后台未能处理请求，请重试。") }));
    return true;
  }
  if (message.type === "photo-pocket:download-progress" && (extensionPopup || page)) {
    if (!Array.isArray(message.ids) || message.ids.length > MAX_ITEMS) return;
    transferStates(message.ids).then(respond, () => respond(null));
    return true;
  }
  if (message.type === "photo-pocket:show-downloads" && (extensionPopup || page || dashboard)) {
    const ids = Array.isArray(message.ids) ? message.ids : [];
    PhotoPocketReveal.reveal(ids).then(respond, () => respond({ ok: false }));
    return true;
  }
  if (message.type === "photo-pocket:download-history" && (extensionPopup || page || dashboard)) {
    PhotoPocketReveal.history().then(respond, () => respond({ ok: false }));
    return true;
  }
  if (message.type === "photo-pocket:save-settings" && (extensionPopup || page || dashboard)) {
    chrome.tabs.create({ url: chrome.runtime.getURL("options.html#save-location") })
      .then(() => respond({ ok: true }), () => respond({ ok: false }));
    return true;
  }
  if (message.type === "photo-pocket:meta-profile" && page && source?.kind === "profile" && message.key === source.key) {
    PhotoPocketMetaProfile.readPage(source.owner, message.cursor).then(respond, () => respond({
      status: "error", error: t("bgMetaConnectError", "无法连接 Meta 接口，请稍后重试或在批量选项中选择自动下滑。")
    }));
    return true;
  }
  if (message.type === "photo-pocket:batch" && (dashboard || page)) {
    if (!source || message.key !== source.key || typeof message.nonce !== "string" || message.nonce.length > 64) {
      respond({ error: t("bgProfileSwitchedError", "当前主页已切换，请在该主页重新打开批量任务。") });
      return;
    }
    const owner = { tabId: sender.tab.id, documentId: sender.documentId, nonce: message.nonce };
    PhotoPocketJobStore.handle(message, owner, source, PhotoPocketOutput.save)
      .then(respond, () => respond(null));
    return true;
  }
});
