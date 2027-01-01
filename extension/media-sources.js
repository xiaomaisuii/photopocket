globalThis.PhotoPocketMediaSources = (() => {
  const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));
  const { MAX_ITEMS, bestPhoto, mediaUrl, photoUrl, instagramPage, postCode } = PhotoPocketMedia;
  const HIDDEN = "[hidden], [aria-hidden='true']";
  const SLIDE = "li, [aria-roledescription='slide']";
  const MINIMUM_SIZE = 140;
  const EMBEDDED_SCRIPTS = "script[type='application/json'], script[type='application/ld+json']";
  const CAROUSEL_QUERY = "photo-pocket:carousel-query";
  const CAROUSEL_RESULT = "photo-pocket:carousel-result";
  const MAX_RESPONSE_SIZE = 4000000;

  function bestAsset(candidates, kind) {
    let best = null;
    for (const { url, width, height } of candidates) {
      const asset = mediaUrl(url);
      const quality = Math.max(Number(width) || 0, Number(height) || 0);
      if (asset?.kind === kind && (!best || quality > best.quality)) {
        best = { kind, url: asset.href, filename: asset.filename, quality };
      }
    }
    return best;
  }

  function readVideo(video) {
    const candidates = [{ url: video.currentSrc, width: video.videoWidth }, { url: video.src }];
    for (const source of video.querySelectorAll("source[src]")) {
      candidates.push({ url: source.src, width: source.width || source.getAttribute("width") });
    }
    const videoAsset = bestAsset(candidates, "video");
    return videoAsset && { ...videoAsset, previewUrl: photoUrl(video.poster)?.href || "", alt: "" };
  }

  function readPhoto(image) {
    const photo = image.naturalWidth && bestPhoto(image);
    return photo ? {
      ...photo,
      kind: "photo",
      previewUrl: photoUrl(image.currentSrc)?.href || photo.url,
      alt: (image.alt || "").slice(0, 250)
    } : null;
  }

  function overlaps(bounds, box) {
    const width = Math.min(bounds.right, box.right) - Math.max(bounds.left, box.left);
    const height = Math.min(bounds.bottom, box.bottom) - Math.max(bounds.top, box.top);
    return width > bounds.width / 2 && height > bounds.height / 2;
  }

  function itemIndex(node) {
    const value = Number(node.closest("[aria-posinset]")?.getAttribute("aria-posinset"));
    return Number.isSafeInteger(value) && value > 0 && value <= 200 ? value : 0;
  }

  function readFrame(root, { accepts, minimumSize = MINIMUM_SIZE } = {}) {
    const nodes = [];
    for (const node of root.querySelectorAll("img, video")) {
      if (node.closest(HIDDEN)) continue;
      const bounds = node.getBoundingClientRect();
      if (Math.min(bounds.width, bounds.height) < minimumSize || (accepts && !accepts(node, bounds))) continue;
      nodes.push({ node, bounds, video: node.tagName === "VIDEO", slide: node.closest(SLIDE) });
    }
    const videos = nodes.filter(({ video }) => video);
    const items = [];
    const slides = [];
    const parts = [];
    const covers = new Set();
    let unavailableVideo = false;
    for (const { node, bounds, video, slide } of nodes) {
      if (!video && videos.some((candidate) => (slide && slide === candidate.slide) || overlaps(bounds, candidate.bounds))) {
        const cover = readPhoto(node);
        if (cover) covers.add(cover.filename);
        continue;
      }
      const item = video ? readVideo(node) : readPhoto(node);
      const poster = video && photoUrl(node.poster);
      if (poster) covers.add(poster.filename);
      if (!item && !video) continue;
      const index = itemIndex(node);
      parts.push(`${node.currentSrc || node.src || node.poster || "video"}@${Math.round(bounds.left)}:${index}`);
      const asset = item ? { ...item, index, bounds } : null;
      slides.push({ asset, index, node, bounds });
      if (asset) items.push(asset);
      else unavailableVideo = true;
    }
    return { items, slides, covers, videoPresent: videos.length > 0, unavailableVideo, signature: parts.join("|") };
  }

  function mediaTimestamp(value) {
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value) && Number.isFinite(Date.parse(value))) {
      return { date: value.slice(0, 10), time: value.includes("T") ? value : "" };
    }
    if (!Number.isFinite(value) || value < 1) return { date: "", time: "" };
    const date = new Date(value >= 1e12 ? value : value * 1000);
    if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() > 9999) return { date: "", time: "" };
    const time = date.toISOString();
    return { date: time.slice(0, 10), time };
  }

  function mediaAuthor(value) {
    return typeof value === "string" && /^[a-z0-9_][a-z0-9_.]{0,29}$/i.test(value) ? value : "";
  }

  function ownerFromLink(value, base) {
    const path = instagramPage(value, base)?.pathname;
    const name = mediaAuthor(path?.match(/^\/([\w.]+)\/?$/)?.[1]);
    return /^(?:accounts|direct|explore|p|reels?|stories)$/i.test(name) ? "" : name;
  }

  function metadata(root, base, code) {
    const times = [...root.querySelectorAll("time[datetime]")];
    const permalinkTime = code && times.find((time) => postCode(time.closest("a[href]")?.getAttribute("href"), base) === code);
    const time = permalinkTime || times[0];
    const headerLinks = [...root.querySelectorAll("header a[href]")];
    let author = "";
    for (const link of headerLinks) {
      author = ownerFromLink(link.getAttribute("href"), base);
      if (author) break;
    }
    author ||= mediaAuthor(instagramPage(base)?.pathname.match(/^\/([\w.]+)\/(?:p|reels?)\//)?.[1]);
    return { author, ...mediaTimestamp(time?.getAttribute("datetime")) };
  }

  function imageCandidates(data) {
    const variants = data.image_versions2?.candidates || data.display_resources;
    return [
      ...(Array.isArray(variants) ? variants.filter(Boolean).map((variant) => ({
        url: variant.url || variant.src, width: variant.width || variant.config_width
      })) : []),
      { url: data.display_url, width: data.dimensions?.width }
    ];
  }

  function embeddedItem(data, index) {
    if (!data || typeof data !== "object") return { item: null, video: false };
    const mediaType = Number(data.media_type);
    const declaredVideo = data.is_video === true || mediaType === 2 || data.__typename === "GraphVideo"
      || data["@type"] === "VideoObject";
    const declaredPhoto = data.is_video === false || mediaType === 1 || data.__typename === "GraphImage"
      || data["@type"] === "ImageObject";
    const photo = bestAsset(imageCandidates(data), "photo");
    const variants = Array.isArray(data.video_versions) ? data.video_versions.filter(Boolean) : [];
    const directVideo = bestAsset([...variants,
      { url: data.video_url || data.contentUrl, width: data.dimensions?.width }
    ], "video");
    const video = declaredVideo || (!declaredPhoto && Boolean(directVideo));
    const asset = video ? directVideo : photo;
    const preview = photo?.url || photoUrl(data.thumbnailUrl)?.href;
    return { item: asset && { ...asset, index, previewUrl: preview || "", alt: "" }, video };
  }

  function readEmbeddedPost(data, code) {
    const directMatch = data.shortcode === code || data.code === code;
    const videoSchema = data["@type"] === "VideoObject" && postCode(data.url) === code;
    if (!directMatch && !videoSchema) return null;
    const slides = data.carousel_media || data.edge_sidecar_to_children?.edges?.map?.((edge) => edge?.node);
    const entries = (Array.isArray(slides) && slides.length ? slides.slice(0, 200) : [data]).map((slide, index) =>
      embeddedItem(slide, index + 1));
    const declared = Number(data.carousel_media_count || data.edge_sidecar_to_children?.count);
    const carousel = data.__typename === "GraphSidecar" || data.media_type === 8;
    const expected = Math.max(entries.length, Array.isArray(slides) ? slides.length : 0,
      Number.isSafeInteger(declared) && declared > 0 ? declared : 0, carousel ? 2 : 0);
    const items = entries.flatMap(({ item }) => item ? [item] : []);
    const missingVideos = entries.flatMap(({ item, video }, index) => video && !item ? [index + 1] : []);
    const photosComplete = entries.length === expected && items.length + missingVideos.length === expected;
    return items.length || expected > 1 || entries.some(({ video }) => video) ? {
      items,
      complete: items.length === expected,
      photosComplete,
      missingVideos,
      expected,
      unavailableVideo: missingVideos.length > 0,
      ...mediaTimestamp(data.taken_at ?? data.taken_at_timestamp ?? data.uploadDate),
      author: mediaAuthor(data.owner?.username || data.user?.username)
    } : null;
  }

  function embeddedPost(scripts, code) {
    let best = null;
    let expected = 0;
    for (const script of scripts) {
      const payload = script.textContent;
      if (!payload || payload.length > 5000000 || !payload.includes(code)) continue;
      try {
        const pending = [JSON.parse(payload)];
        while (pending.length) {
          const data = pending.pop();
          if (!data || typeof data !== "object") continue;
          const match = readEmbeddedPost(data, code);
          if (match) expected = Math.max(expected, match.expected);
          if (match && (!best || match.items.length > best.items.length
              || (match.items.length === best.items.length && match.complete && !best.complete))) best = match;
          for (const value of Object.values(data)) {
            if (value && typeof value === "object") pending.push(value);
          }
        }
      } catch {
        // Ignore non-JSON scripts and invalid page data.
      }
    }
    return best && (best.expected < expected ? { ...best, expected, complete: false, photosComplete: false } : best);
  }

  function embeddedPostFromEmbed(scripts, code) {
    for (const script of scripts) {
      const body = script.textContent;
      if (!body || body.length > 5000000 || !body.includes(code)) continue;
      for (const [, encoded] of body.matchAll(/"contextJSON"\s*:\s*("(?:[^"\\]|\\.)*")/g)) {
        try {
          const context = JSON.parse(JSON.parse(encoded));
          const media = context?.gql_data?.shortcode_media;
          if (context?.context?.shortcode !== code || !["GraphSidecar", "GraphImage", "GraphVideo"].includes(context.context.type)
              || context.context.copyright_blocked || media?.shortcode !== code) continue;
          const result = readEmbeddedPost({ ...media, __typename: context.context.type }, code);
          if (result) return result;
        } catch {
          // The embed boot script is data only. Ignore unknown or malformed payloads.
        }
      }
    }
    return null;
  }

  function completeCarousels(text) {
    if (typeof text !== "string" || text.length > MAX_RESPONSE_SIZE
        || !/carousel_media|edge_sidecar_to_children/.test(text)) return [];
    const parse = (value) => {
      try { return JSON.parse(value.trim().replace(/^for\s*\(\s*;\s*;\s*\)\s*;/, "")); }
      catch { return null; }
    };
    const whole = parse(text);
    const pending = whole ? [whole] : text.split(/\r?\n/).map(parse);
    const posts = [];
    while (pending.length) {
      const data = pending.pop();
      if (!data || typeof data !== "object") continue;
      const code = data.code || data.shortcode;
      if (typeof code === "string" && /^[\w-]{1,64}$/.test(code)
          && (Array.isArray(data.carousel_media) || Array.isArray(data.edge_sidecar_to_children?.edges))) {
        const result = readEmbeddedPost(data, code);
        if (result?.photosComplete && result.expected > 1) posts.push({ ...result, code });
      }
      for (const item of Object.values(data)) if (item && typeof item === "object") pending.push(item);
    }
    return posts;
  }

  function pageCarousel(code) {
    if (typeof CustomEvent !== "function") return null;
    let result = null;
    const receive = (event) => {
      if (typeof event.detail !== "string" || event.detail.length > MAX_RESPONSE_SIZE) return;
      try {
        const data = JSON.parse(event.detail);
        if (data?.code !== code || !Array.isArray(data.items) || !Array.isArray(data.missingVideos)
            || !Number.isSafeInteger(data.expected) || data.expected < 2 || data.expected > MAX_ITEMS
            || data.expected !== data.items.length + data.missingVideos.length) return;
        const validIndex = (index) => Number.isSafeInteger(index) && index > 0 && index <= data.expected;
        const items = data.items.map((item) => {
          const asset = mediaUrl(item?.url);
          return asset && validIndex(item.index) && {
            kind: asset.kind, url: asset.href, filename: asset.filename, index: item.index
          };
        });
        if (!items.every(Boolean) || !data.missingVideos.every(validIndex)
            || new Set([...data.missingVideos, ...items.map((item) => item.index)]).size !== data.expected) return;
        result = { items, complete: data.missingVideos.length === 0, photosComplete: true, expected: data.expected,
          author: mediaAuthor(data.author), ...mediaTimestamp(data.time || data.date) };
      } catch {
        // Ignore messages without a complete, valid carousel.
      }
    };
    document.addEventListener(CAROUSEL_RESULT, receive);
    try {
      document.dispatchEvent(new CustomEvent(CAROUSEL_QUERY, { detail: code }));
    } finally {
      document.removeEventListener(CAROUSEL_RESULT, receive);
    }
    return result;
  }

  async function readPostData({ code, kind, permalink }, base,
    { credentials = "same-origin", signal, allowEmbed = false, photosOnly = false, expected = 0, onEmbed, onIssue } = {}) {
    const page = instagramPage(base);
    if (!page || typeof code !== "string" || !/^[\w-]{1,64}$/.test(code)) return null;
    const canonical = new URL(`/${kind === "reel" ? "reel" : "p"}/${code}/`, page.origin);
    const target = permalink ? instagramPage(permalink, base) : canonical;
    if (target?.origin !== page.origin || postCode(target.href) !== code) return null;
    let best = null;
    const embedPath = `${canonical.pathname}embed/`;
    const paths = new Set();
    const withEmbed = allowEmbed && kind !== "reel";
    if (withEmbed && expected > 1) paths.add(embedPath);
    paths.add(target.pathname);
    paths.add(canonical.pathname);
    if (withEmbed) paths.add(embedPath);
    let pageSignal;
    let minimum = expected;
    for (const path of paths) {
      if (signal?.aborted) break;
      let requestSignal;
      try {
        const isEmbed = path === embedPath;
        const timeout = isEmbed ? AbortSignal.timeout(4500) : (pageSignal ||= AbortSignal.timeout(6000));
        requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
        if (requestSignal.aborted) continue;
        if (isEmbed) onEmbed?.();
        const url = new URL(path, page.origin);
        const result = await fetch(url.href, { credentials, redirect: "error", signal: requestSignal });
        if (onIssue && (result.status === 429 || (!isEmbed && result.status === 401))) {
          if (result.status === 429) onIssue("rate-limit", retryAfterDate(result.headers?.get("Retry-After")));
          else onIssue("sign-in");
          break;
        }
        if (result.status >= 500) onIssue?.("temporary");
        const response = instagramPage(result.url);
        if (!result.ok || response?.origin !== page.origin
            || (isEmbed ? response.pathname !== embedPath : postCode(response.href) !== code)) continue;
        const post = document.createElement("template");
        post.innerHTML = await result.text();
        const data = isEmbed ? embeddedPostFromEmbed(post.content.querySelectorAll("script"), code)
          : embeddedPost(post.content.querySelectorAll(EMBEDDED_SCRIPTS), code);
        if (!data) continue;
        minimum = Math.max(minimum, data.expected);
        if ((data.complete || (photosOnly && data.photosComplete)) && data.expected >= minimum) return data;
        if (!best || data.items.length > best.items.length
            || (data.items.length === best.items.length && data.expected > best.expected)) best = data;
      } catch (error) {
        if (!signal?.aborted && (requestSignal?.aborted || ["TypeError", "TimeoutError"].includes(error?.name))) {
          onIssue?.("temporary");
        }
        // A failed URL may still have an equivalent permalink on the same host.
      }
    }
    return best && { ...best, expected: minimum, complete: false, photosComplete: false };
  }

  function retryAfterDate(value, now = Date.now()) {
    if (typeof value !== "string") return null;
    const text = value.trim();
    const until = /^\d+$/.test(text) ? now + Number(text) * 1000
      : /^[A-Za-z]{3,9}[, ]/.test(text) ? Date.parse(text) : NaN;
    return Number.isFinite(until) && until <= 8640000000000000 ? Math.max(until, now + 1000) : null;
  }

  async function readBatchPostData(entry, base, options = {}) {
    let issue;
    let retryAt;
    async function read(expected) {
      const data = await readPostData(entry, base, {
        ...options, expected, onIssue(kind, until) {
          issue = kind;
          retryAt = until;
        }
      });
      if (issue === "rate-limit") {
        const error = new Error(t("igRateLimitError", "Instagram 暂时限制了请求（429）。"));
        error.name = "InstagramRateLimit";
        error.retryAt = retryAt;
        throw error;
      }
      if (issue === "sign-in") throw new Error(t("igSignInRequiredError", "Instagram 要求重新登录（401）。请恢复登录后点「继续」。"));
      return data;
    }

    const first = await read(options.expected);
    if (issue !== "temporary" || first?.complete || (options.photosOnly && first?.photosComplete) || options.signal?.aborted) return first;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    if (options.signal?.aborted) return first;
    issue = undefined;
    const second = await read(Math.max(options.expected || 0, first?.expected || 0));
    return (second?.items.length ?? -1) >= (first?.items.length ?? -1) ? second : first;
  }

  const RELOAD_DOWNLOAD_LABEL = t("reloadPageRetry", "点击刷新页面后重试");

  function downloadNeedsRefresh(runtime, error) {
    return !runtime?.id || /extension context invalidated/i.test(error?.message || "");
  }

  function downloadStatus(result, count) {
    if (!result) return t("downloadNoResponse", "下载后台未响应，请重试。");
    let saved = 0;
    let queued = 0;
    for (let index = 0; index < count; index++) {
      if (result.saved?.[index] === true) saved++;
      else if (result.queued?.[index] === true) queued++;
    }
    const failed = count - saved - queued;
    const parts = [
      saved && t("statusSavedCount", "已保存 $1 项", [saved]),
      queued && t("statusQueuedCount", "已提交 $1 项", [queued]),
      failed && t("statusFailedCount", "$1 项失败", [failed])
    ];
    const sep = t("listSeparator", "，");
    const end = t("sentenceEnd", "。");
    return `${parts.filter(Boolean).join(sep)}${end}${result.error || ""}`;
  }

  return { readPhoto, readVideo, readFrame, embeddedPost, readPostData, readBatchPostData, EMBEDDED_SCRIPTS, metadata, ownerFromLink,
    completeCarousels, pageCarousel, CAROUSEL_QUERY, CAROUSEL_RESULT, MAX_RESPONSE_SIZE,
    downloadStatus, downloadNeedsRefresh, RELOAD_DOWNLOAD_LABEL };
})();
