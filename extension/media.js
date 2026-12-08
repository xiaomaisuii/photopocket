globalThis.PhotoPocketMedia = (() => {
  const MAX_ITEMS = 200;
  const POST_CODE = /^[A-Za-z0-9_-]{1,64}$/;
  const IMAGE_FILE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,179}\.(?:jpe?g|png|webp|avif|gif|hei[cf])$/i;
  const VIDEO_FILE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,179}\.(?:mp4|webm|mov|m4v)$/i;
  const DEFAULT_SETTINGS = { folder: "Instagram", naming: "original", profileFolders: true, postFolders: true };

  function parseUrl(value, base) {
    try {
      return typeof value === "string" && value ? new URL(value, base) : null;
    } catch {
      return null;
    }
  }

  function instagramPage(value, base) {
    const url = parseUrl(value, base);
    return url?.protocol === "https:" && !url.port && !url.username && !url.password
      && ["instagram.com", "www.instagram.com"].includes(url.hostname) ? url : null;
  }

  function postReference(value, base) {
    const url = instagramPage(value, base);
    const match = url?.pathname.match(/^\/(?:[\w.]+\/)?(p|reels?)\/([\w-]{1,64})\/?$/);
    return match ? { code: match[2], kind: match[1] === "p" ? "post" : "reel" } : null;
  }

  function postCode(value, base) {
    return postReference(value, base)?.code ?? null;
  }

  function mediaUrl(value) {
    const url = parseUrl(value);
    if (url?.protocol !== "https:" || url.username || url.password || url.port) return null;
    const allowedHost = url.hostname.endsWith(".cdninstagram.com")
      || /^instagram[.-][a-z0-9.-]+\.fbcdn\.net$/.test(url.hostname)
      || /^scontent[.-][a-z0-9.-]+\.fbcdn\.net$/.test(url.hostname);
    const filename = url.pathname.split("/").pop();
    if (!allowedHost) return null;
    if (IMAGE_FILE.test(filename)) return { href: url.href, filename, kind: "photo" };
    if (VIDEO_FILE.test(filename)) return { href: url.href, filename, kind: "video" };
    return null;
  }

  function photoUrl(value) {
    const asset = mediaUrl(value);
    return asset?.kind === "photo" ? asset : null;
  }

  function bestPhoto(image) {
    // Density descriptors refer to the layout width. Width descriptors are already in pixels.
    const candidates = [[image.currentSrc || image.src, image.naturalWidth || 1]];
    for (const match of (image.srcset || "").matchAll(/(https:\/\/\S+?)\s+([\d.]+)(w|x)\s*(?:,|$)/g)) {
      const width = Number(match[2]);
      candidates.push([match[1], match[3] === "w" ? width : width * (image.clientWidth || 1)]);
    }
    candidates.sort((first, second) => second[1] - first[1]);
    for (const [value, quality] of candidates) {
      const photo = photoUrl(value);
      if (photo) return { url: photo.href, filename: photo.filename, quality };
    }
    return null;
  }

  function photoKey(code, photo) {
    return `${code}/${photo.filename}`;
  }

  function downloadFolder(value) {
    if (typeof value !== "string") return null;
    const folder = value.trim();
    if (!folder) return "";
    if (folder.length > 100 || /[<>:"\\|?*\u0000-\u001f]/.test(folder)) return null;
    const safe = folder.split("/").every((part) =>
      part && part === part.trim() && !part.endsWith(".")
      && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
    return safe ? folder : null;
  }

  function downloadSettings(value) {
    return {
      folder: downloadFolder(value?.folder) ?? DEFAULT_SETTINGS.folder,
      naming: ["sequence", "prefixed"].includes(value?.naming) ? value.naming : DEFAULT_SETTINGS.naming,
      profileFolders: value?.profileFolders !== false,
      postFolders: value?.postFolders !== false
    };
  }

  function downloadFile(code, photo, settings = DEFAULT_SETTINGS, profile = "", sequence = 1) {
    if (typeof code !== "string" || !POST_CODE.test(code) || !photo
        || (!IMAGE_FILE.test(photo.filename) && !VIDEO_FILE.test(photo.filename))) return null;
    const config = downloadSettings(settings);
    const directory = [config.folder];
    if (config.profileFolders && typeof profile === "string" && /^[a-z0-9_.]{1,30}$/i.test(profile)) {
      const name = profile.replace(/^\.+|\.+$/g, "");
      if (name) directory.push(downloadFolder(name) ?? `_${name}`);
    }
    if (config.postFolders) directory.push(code);

    let name = photo.filename;
    if (config.naming === "sequence") {
      const extension = name.split(".").pop();
      const index = Number.isSafeInteger(sequence) && sequence > 0 ? sequence : 1;
      name = `${code}_${String(index).padStart(3, "0")}.${extension}`;
    } else if (config.naming === "prefixed") {
      name = `${code}_${name}`;
    }
    return [...directory.filter(Boolean), name].join("/");
  }

  return {
    MAX_ITEMS, DEFAULT_SETTINGS, instagramPage, postReference, postCode, mediaUrl, photoUrl, bestPhoto, photoKey,
    downloadFolder, downloadSettings, downloadFile
  };
})();
