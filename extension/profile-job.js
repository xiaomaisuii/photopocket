globalThis.PhotoPocketProfileJob = (() => {
  const { instagramPage, postReference } = PhotoPocketMedia;
  const reserved = new Set([
    "about", "accounts", "ads", "api", "developer", "direct", "directory",
    "explore", "legal", "p", "privacy", "reel", "reels", "stories", "web"
  ]);

  function profileName(value) {
    const url = instagramPage(value);
    const name = url?.pathname.match(/^\/([a-z0-9_.]{1,30})\/?$/i)?.[1]?.toLowerCase();
    return name && !reserved.has(name) ? name : null;
  }

  function listPosts(links, { base, acceptReels = false, allowOtherOwners = false, owner, limit }) {
    const entries = new Map();
    const profile = owner || profileName(base);
    for (const link of links) {
      const entry = postReference(link, base);
      if (!entry || (!acceptReels && entry.kind === "reel")) continue;
      const [, prefix] = new URL(link, base).pathname.split("/");
      if (allowOtherOwners || ["p", "reel", "reels"].includes(prefix) || prefix.toLowerCase() === profile) {
        if (!entries.has(entry.code)) entries.set(entry.code, { ...entry, permalink: link });
      }
      if (limit && entries.size >= limit) break;
    }
    return [...entries.values()];
  }

  async function discoverPosts({ read, advance, wait, running, limit = 20000, onCount }) {
    const found = new Map();
    let quiet = 0;
    let waiting = 0;
    const result = (reason) => ({ entries: [...found.values()], reason });
    while (running()) {
      const previous = found.size;
      for (const entry of read()) {
        if (!found.has(entry.code)) found.set(entry.code, entry);
        if (found.size >= limit) break;
      }
      if (found.size !== previous) onCount?.(found.size);
      if (found.size >= limit) return result("limit");

      const { bottom, moved, loading } = advance();
      const unchanged = found.size === previous && (bottom || !moved);
      quiet = unchanged && !loading ? quiet + 1 : 0;
      waiting = unchanged ? waiting + 1 : 0;
      if (quiet >= 5) return result(bottom ? "end" : "stalled");
      if (waiting >= 18) return result("stalled");
      await wait(bottom || !moved ? 900 : 400);
    }
    return result("cancelled");
  }

  function postReport(data, preview) {
    const photos = data?.items.map((item) => ({ ...item, author: data.author, date: data.date, time: data.time })) || [];
    const usedPreview = !photos.length && preview && !data?.unavailableVideo;
    if (usedPreview) photos.push(preview);
    return { photos, date: data?.date, time: data?.time, author: data?.author || preview?.author,
      incomplete: !data?.complete, photosComplete: data?.complete === true || data?.photosComplete === true,
      unavailableVideo: data?.unavailableVideo === true,
      preview: Boolean(usedPreview), unreadable: !data && !usedPreview };
  }

  return { profileName, listPosts, discoverPosts, postReport };
})();
