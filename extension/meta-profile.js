globalThis.PhotoPocketMetaProfile = (() => {
  const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));
  const { mediaUrl, postReference } = PhotoPocketMedia;
  const origin = "https://graph.facebook.com";
  const permission = origin + "/*";
  const settingsKey = "metaDiscovery";
  const accountId = /^\d{5,30}$/;
  const cursorPattern = /^[A-Za-z0-9_+=/-]{1,1024}$/;
  const fields = "id,permalink,media_type,media_url,timestamp,children.limit(50){id,media_type,media_url}";
  const incomplete = t("metaIncompleteList", "Meta 未返回完整的帖子列表，本次处理已找到的帖子。");

  function validSettings(settings) {
    return typeof settings?.id === "string" && accountId.test(settings.id) && typeof settings.token === "string"
      && /^[\x21-\x7E]{1,4096}$/.test(settings.token);
  }

  function requestUrl(id, username, cursor = "") {
    if (!accountId.test(id) || !/^[a-z0-9_.]{1,30}$/i.test(username)
        || typeof cursor !== "string" || (cursor && !cursorPattern.test(cursor))) {
      throw new Error(t("metaInvalidParams", "Meta 请求参数无效。"));
    }
    const edge = cursor ? `media.limit(50).after(${cursor})` : "media.limit(50)";
    const url = new URL(`/v27.0/${id}`, origin);
    url.searchParams.set("fields", `business_discovery.username(${username}){media_count,${edge}{${fields}}}`);
    return url;
  }

  function postFrom(row, author) {
    const entry = postReference(row?.permalink);
    if (!entry) return null;
    const children = row.media_type === "CAROUSEL_ALBUM" ? row.children?.data : [row];
    const nodes = Array.isArray(children) ? children : [];
    let complete = nodes.length > 0 && !row.children?.paging?.next;
    let unavailableVideo = false;
    const items = nodes.flatMap((node, index) => {
      const asset = mediaUrl(node?.media_url);
      const kind = node?.media_type === "VIDEO" ? "video" : node?.media_type === "IMAGE" ? "photo" : "";
      if (!asset || asset.kind !== kind) {
        if (kind === "video") unavailableVideo = true;
        else complete = false;
        return [];
      }
      return [{ url: asset.href, kind, index: index + 1, mediaId: String(node.id || "") }];
    });
    const time = typeof row.timestamp === "string" && Number.isFinite(Date.parse(row.timestamp)) ? row.timestamp : "";
    return { entry: { ...entry, provider: "meta" },
      data: { items, author, date: time.slice(0, 10), time, complete, unavailableVideo } };
  }

  function parsePage(payload, status, author, cursor = "") {
    const error = payload?.error;
    if (status < 200 || status >= 300 || error) {
      if (!cursor && status === 400 && error?.code === 100 && !error.is_transient
          && /^(?:\(#100\)\s*)?(?:Cannot find User|.*not (?:an?|a valid) (?:Instagram )?(?:Business|Creator)(?: or Creator)? account)\.?$/i.test(error.message || "")) {
        return { status: "unsupported" };
      }
      if ([102, 190].includes(error?.code)) return { status: "error", error: t("metaTokenExpired", "Meta 访问令牌已过期或无效，请在拾图下载设置中更新后重试。") };
      if ([10, 200].includes(error?.code)) return { status: "error", error: t("metaPermissionDenied", "Meta 授权不足，请检查应用和访问令牌的权限，或在批量选项中选择自动下滑。") };
      if (status === 429 || [4, 17, 32, 613, 80002].includes(error?.code)) {
        return { status: "error", error: t("metaRateLimited", "Meta 请求已受限，请稍后重试。") };
      }
      return { status: "error", error: t("metaQueryFailed", "Meta 查询未成功，请稍后重试或在批量选项中选择自动下滑。") };
    }
    if (!cursor && payload?.business_discovery === null) return { status: "unsupported" };
    const profile = payload?.business_discovery;
    const total = Number.isSafeInteger(profile?.media_count) && profile.media_count >= 0 ? profile.media_count : null;
    const rows = profile?.media?.data ?? (total === 0 ? [] : null);
    if (!Array.isArray(rows)) return { status: "error", error: t("metaUnreadableList", "Meta 未返回可读取的帖子列表，请重试。") };
    const after = profile.media?.paging?.cursors?.after || "";
    const posts = rows.map((row) => postFrom(row, author)).filter(Boolean);
    return { status: "ok", total, posts, cursor: cursorPattern.test(after) ? after : "",
      incomplete: posts.length !== rows.length || Boolean(after && !cursorPattern.test(after)) };
  }

  async function readPage(author, cursor) {
    const { [settingsKey]: settings } = await chrome.storage.session.get(settingsKey);
    if (!validSettings(settings) || !(await chrome.permissions.contains({ origins: [permission] }))) {
      return { status: "unconfigured" };
    }
    const url = requestUrl(settings.id, author, cursor);
    const response = await fetch(url, {
      credentials: "omit", redirect: "error",
      headers: { Authorization: `Bearer ${settings.token}` }, signal: AbortSignal.timeout(20000)
    });
    const payload = await response.json().catch(() => null);
    return parsePage(payload, response.status, author, cursor);
  }

  async function collect({ readPage, running = () => true, onCount, limit = 20000 }) {
    const posts = new Map();
    const seenCursors = new Set();
    let cursor = "";
    let partial = false;
    while (running()) {
      const page = await readPage(cursor);
      if (!running()) break;
      if (page?.status !== "ok") {
        if (!cursor && ["unconfigured", "unsupported"].includes(page?.status)) return { reason: page.status, posts };
        throw new Error(page?.error || t("metaContinueError", "无法继续读取 Meta 帖子列表，请重试。"));
      }
      partial ||= page.incomplete === true;
      for (const post of page.posts) {
        posts.set(post.entry.code, post);
        if (posts.size >= limit) break;
      }
      onCount?.(posts.size);
      if (posts.size >= limit) return { reason: partial ? "incomplete" : "limit", posts };
      if (!page.cursor || seenCursors.has(page.cursor) || !page.posts.length) {
        const unfinished = partial || (page.total !== null && posts.size < page.total)
          || (Boolean(page.cursor) && page.total !== posts.size);
        return { reason: unfinished ? "incomplete" : "end", posts };
      }
      seenCursors.add(page.cursor);
      cursor = page.cursor;
    }
    return { reason: "cancelled", posts };
  }

  return { settingsKey, permission, incomplete, validSettings, requestUrl, parsePage, readPage, collect };
})();
