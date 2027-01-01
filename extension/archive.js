globalThis.PhotoPocketArchive = (() => {
  const t = (key, fallback, subs) => globalThis.PhotoPocketI18n ? PhotoPocketI18n.t(key, fallback, subs) : (subs === undefined ? fallback : String(fallback).replace(/\$(\d+)/g, (_, i) => (Array.isArray(subs) ? subs : [subs])[Number(i) - 1] ?? ""));
  const MAX_BYTES = 128 * 1024 * 1024;
  const MAX_ENTRIES = 200;
  const utf8 = new TextEncoder();
  const crcTable = Array.from({ length: 256 }, (_, value) => {
    let crc = value;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return crc;
  });

  async function checksum(blob) {
    const reader = blob.stream().getReader();
    let crc = 0xffffffff;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return (crc ^ 0xffffffff) >>> 0;
        for (const byte of value) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
      }
    } finally {
      reader.releaseLock();
    }
  }

  function safePath(path) {
    return typeof path === "string" && path.length <= 1024 && path.split("/").every((part) =>
      part && part === part.trim() && !part.endsWith(".") && !/[<>:"\\|?*\u0000-\u001f\u007f]/.test(part));
  }

  function dosDate(date) {
    const [year, month, day] = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.split("-").map(Number) : [1980, 1, 1];
    return ((Math.min(Math.max(year, 1980), 2107) - 1980) << 9) | (month << 5) | day;
  }

  async function create(entries) {
    if (!entries.length || entries.length > MAX_ENTRIES) throw new Error(t("zipMaxEntriesError", "单个 ZIP 最多支持 200 个文件。"));
    const names = new Set();
    let total = 0;
    const files = [];
    const index = [];
    let offset = 0;
    let indexLength = 0;
    for (const { path, data, date } of entries) {
      if (!safePath(path) || names.has(path.toLowerCase()) || !(data instanceof Blob)) {
        throw new Error(t("zipInvalidPathError", "ZIP 包含无效或重复的文件路径。"));
      }
      names.add(path.toLowerCase());
      total += data.size;
      if (total > MAX_BYTES) throw new Error(t("zipMaxBytesError", "单个 ZIP 的媒体总大小最多为 128 MiB，请分批打包。"));
      const name = utf8.encode(path);
      const crc = await checksum(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true); // UTF-8, stored without recompressing the media.
      local.setUint16(12, dosDate(date), true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.size, true);
      local.setUint32(22, data.size, true);
      local.setUint16(26, name.length, true);
      files.push(local.buffer, name, data);

      const central = new DataView(new ArrayBuffer(46));
      central.setUint32(0, 0x02014b50, true);
      central.setUint16(4, 20, true);
      new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(local.buffer, 4, 26));
      central.setUint32(42, offset, true);
      index.push(central.buffer, name);
      indexLength += central.byteLength + name.length;
      offset += local.byteLength + name.length + data.size;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, indexLength, true);
    end.setUint32(16, offset, true);
    return new Blob([...files, ...index, end.buffer], { type: "application/zip" });
  }

  return { create, safePath, MAX_BYTES, MAX_ENTRIES };
})();
