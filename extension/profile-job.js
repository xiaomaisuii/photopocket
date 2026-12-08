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

  function postReport(data, preview) {
    const photos = data?.items.map((item) => ({ ...item, author: data.author, date: data.date, time: data.time })) || [];
    const usedPreview = !photos.length && preview && !data?.unavailableVideo;
    if (usedPreview) photos.push(preview);
    return { photos, date: data?.date, author: data?.author || preview?.author,
      incomplete: !data?.complete, unavailableVideo: data?.unavailableVideo === true,
      preview: Boolean(usedPreview), unreadable: !data && !usedPreview };
  }

  return { profileName, listPosts, postReport };
})();
