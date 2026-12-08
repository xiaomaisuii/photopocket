globalThis.PhotoPocketLinkImport = (() => {
  const { postReference } = PhotoPocketMedia;
  const separator = /[,\r\n]/;

  function* csvFields(text) {
    let cursor = 0;
    while (cursor < text.length) {
      let quoted = null;
      let closed = false;
      if (text[cursor] === '"') {
        quoted = "";
        cursor++;
        while (cursor < text.length) {
          const character = text[cursor++];
          if (character !== '"') {
            quoted += character;
          } else if (text[cursor] === '"') {
            quoted += '"';
            cursor++;
          } else {
            closed = true;
            break;
          }
        }
      }

      const start = cursor;
      while (cursor < text.length && !separator.test(text[cursor])) cursor++;
      const remainder = text.slice(start, cursor);
      yield quoted === null ? { value: remainder, valid: true }
        : { value: quoted, valid: closed && !remainder.trim() };
      cursor++;
    }
  }

  function* textLines(text) {
    for (const value of text.split(/\r\n?|\n/)) yield { value, valid: true };
  }

  function parse(input, { csv = false } = {}) {
    const text = input.replace(/^\uFEFF/, "");
    const entries = new Map();
    let duplicates = 0;
    let invalid = 0;
    for (const field of csv ? csvFields(text) : textLines(text)) {
      const value = field.value.trim();
      if (!value || (csv && !/^https?:/i.test(value))) continue;
      const reference = field.valid && /^https:\/\/[^/]/i.test(value) && !/[\\\s\x00-\x1f\x7f"<>]/.test(value)
        ? postReference(value) : null;
      if (!reference) invalid++;
      else if (entries.has(reference.code)) duplicates++;
      else entries.set(reference.code, reference);
    }
    return { entries: [...entries.values()], duplicates, invalid };
  }

  return { parse };
})();
