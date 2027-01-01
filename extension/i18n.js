globalThis.PhotoPocketI18n = (() => {
  function format(text, substitutions) {
    if (substitutions === undefined) return text;
    const list = Array.isArray(substitutions) ? substitutions.map(String) : [String(substitutions)];
    return String(text).replace(/\$(\d+)/g, (match, index) => {
      const value = list[Number(index) - 1];
      return value === undefined ? match : value;
    });
  }

  function t(key, fallback, substitutions) {
    const subs = substitutions === undefined
      ? undefined
      : (Array.isArray(substitutions) ? substitutions.map(String) : [String(substitutions)]);
    if (typeof chrome !== "undefined" && typeof chrome?.i18n?.getMessage === "function") {
      try {
        const message = chrome.i18n.getMessage(key, subs);
        if (message) return message;
      } catch {
        // Fall through to fallback string.
      }
    }
    return format(fallback ?? key, subs);
  }

  function apply(root = typeof document !== "undefined" ? document : null) {
    if (!root || typeof root.querySelectorAll !== "function") return;
    if (root === document && document?.documentElement && typeof chrome !== "undefined" && typeof chrome?.i18n?.getUILanguage === "function") {
      try {
        const lang = chrome.i18n.getUILanguage();
        if (lang) document.documentElement.lang = lang;
      } catch {
        // Ignore unavailable locale API.
      }
    }
    for (const node of root.querySelectorAll("[data-i18n]")) {
      const key = node.getAttribute("data-i18n");
      const message = key && t(key, node.textContent);
      if (message) node.textContent = message;
    }
    for (const [attr, target] of [
      ["data-i18n-placeholder", "placeholder"],
      ["data-i18n-title", "title"],
      ["data-i18n-aria-label", "aria-label"]
    ]) {
      for (const node of root.querySelectorAll(`[${attr}]`)) {
        const key = node.getAttribute(attr);
        const message = key && t(key, node.getAttribute(target) ?? "");
        if (message) node.setAttribute(target, message);
      }
    }
  }

  return { t, apply };
})();
