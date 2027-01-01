const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const EXT_DIR = path.join(__dirname, "../extension");
const LOCALES = ["en", "zh_CN", "zh_TW", "ja", "ko", "es", "pt_BR", "fr", "de"];
const VALID_KEY = /^[A-Za-z0-9_@]+$/;
const placeholdersOf = (str) => [...new Set([...String(str).matchAll(/\$\d+/g)].map((m) => m[0]))].sort().join(",");

function readLocale(locale) {
  return JSON.parse(fs.readFileSync(path.join(EXT_DIR, "_locales", locale, "messages.json"), "utf8"));
}

test("manifest configures default_locale and __MSG_*__ tokens", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
  assert.equal(manifest.default_locale, "en");
  assert.equal(manifest.name, "__MSG_extName__");
  assert.equal(manifest.description, "__MSG_extDescription__");
  assert.equal(manifest.action.default_title, "__MSG_extName__");
  assert.equal(manifest.content_scripts[1].js[0], "i18n.js");
  assert.equal(manifest.content_scripts[0].js.includes("i18n.js"), false);
});

test("all 9 locales have identical keys, valid metadata, matching placeholders, and store length limits", () => {
  const en = readLocale("en");
  const enKeys = Object.keys(en).sort();
  assert.ok(enKeys.length >= 300);

  for (const locale of LOCALES) {
    const dict = readLocale(locale);
    const keys = Object.keys(dict).sort();
    assert.deepEqual(keys, enKeys, `Key mismatch in ${locale}`);
    assert.ok(dict.extName.message.length > 0 && dict.extName.message.length <= 75, `${locale} extName length`);
    assert.ok(dict.extDescription.message.length > 0 && dict.extDescription.message.length <= 132, `${locale} extDescription length`);
    for (const key of keys) {
      assert.match(key, VALID_KEY, `Invalid key ${key} in ${locale}`);
      assert.equal(typeof dict[key].message, "string", `${locale}.${key} message must be string`);
      assert.ok(dict[key].message.length > 0, `${locale}.${key} must be non-empty`);
      assert.equal(
        placeholdersOf(dict[key].message),
        placeholdersOf(en[key].message),
        `Placeholder mismatch for ${locale}.${key}`
      );
    }
  }
});

test("every key referenced by manifest, HTML, and JS exists in all 9 locales", () => {
  const referenced = new Set();
  for (const file of fs.readdirSync(EXT_DIR).sort()) {
    const full = path.join(EXT_DIR, file);
    if (!fs.statSync(full).isFile()) continue;
    const text = fs.readFileSync(full, "utf8");
    if (file === "manifest.json") {
      for (const m of text.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) referenced.add(m[1]);
    } else if (file.endsWith(".html")) {
      for (const m of text.matchAll(/data-i18n(?:-placeholder|-title|-aria-label)?="([A-Za-z0-9_]+)"/g)) referenced.add(m[1]);
    } else if (file.endsWith(".js") && file !== "i18n.js") {
      for (const m of text.matchAll(/\bt\(\s*"([A-Za-z0-9_]+)"/g)) referenced.add(m[1]);
    }
  }
  assert.ok(referenced.size >= 300);
  for (const locale of LOCALES) {
    const dict = readLocale(locale);
    for (const key of referenced) {
      assert.ok(key in dict, `Missing key "${key}" in locale "${locale}"`);
    }
  }
});

test("PhotoPocketI18n.t uses chrome.i18n when available and formats fallbacks otherwise", () => {
  const source = fs.readFileSync(path.join(EXT_DIR, "i18n.js"), "utf8");
  const fallbackCtx = vm.createContext({});
  vm.runInContext(source, fallbackCtx);
  assert.equal(fallbackCtx.PhotoPocketI18n.t("missing", "已保存 $1 / $2", [3, 9]), "已保存 3 / 9");
  assert.equal(fallbackCtx.PhotoPocketI18n.t("missing", "单参数 $1", "abc"), "单参数 abc");

  const calls = [];
  const mockedCtx = vm.createContext({
    chrome: {
      i18n: {
        getMessage(key, subs) {
          calls.push([key, subs]);
          return key === "hello" ? `Hello ${subs?.[0]}` : "";
        }
      }
    }
  });
  vm.runInContext(source, mockedCtx);
  assert.equal(mockedCtx.PhotoPocketI18n.t("hello", "你好 $1", ["World"]), "Hello World");
  assert.equal(mockedCtx.PhotoPocketI18n.t("empty", "回退文案"), "回退文案");
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), ["hello", ["World"]]);
});

test("PhotoPocketI18n.apply translates DOM attributes and tolerates minimal mocks", () => {
  const source = fs.readFileSync(path.join(EXT_DIR, "i18n.js"), "utf8");
  const nodes = {
    "[data-i18n]": [{ textContent: "old", getAttribute: (k) => (k === "data-i18n" ? "titleKey" : null) }],
    "[data-i18n-placeholder]": [{ attrs: { "data-i18n-placeholder": "phKey" }, getAttribute(k) { return this.attrs[k] ?? null; }, setAttribute(k, v) { this.attrs[k] = v; } }],
    "[data-i18n-title]": [{ attrs: { "data-i18n-title": "tipKey" }, getAttribute(k) { return this.attrs[k] ?? null; }, setAttribute(k, v) { this.attrs[k] = v; } }],
    "[data-i18n-aria-label]": [{ attrs: { "data-i18n-aria-label": "ariaKey" }, getAttribute(k) { return this.attrs[k] ?? null; }, setAttribute(k, v) { this.attrs[k] = v; } }]
  };
  const doc = {
    documentElement: { lang: "zh-CN" },
    querySelectorAll: (selector) => nodes[selector] || []
  };
  const messages = {
    titleKey: "Translated Title",
    phKey: "Enter path",
    tipKey: "Tooltip",
    ariaKey: "Accessible label"
  };
  const ctx = vm.createContext({
    document: doc,
    chrome: {
      i18n: {
        getUILanguage: () => "ja",
        getMessage: (key) => messages[key] || ""
      }
    }
  });
  vm.runInContext(source, ctx);
  ctx.PhotoPocketI18n.apply();
  assert.equal(doc.documentElement.lang, "ja");
  assert.equal(nodes["[data-i18n]"][0].textContent, "Translated Title");
  assert.equal(nodes["[data-i18n-placeholder]"][0].attrs.placeholder, "Enter path");
  assert.equal(nodes["[data-i18n-title]"][0].attrs.title, "Tooltip");
  assert.equal(nodes["[data-i18n-aria-label]"][0].attrs["aria-label"], "Accessible label");

  // Must not throw on minimal mock documents without querySelectorAll (e.g. popup tests).
  ctx.PhotoPocketI18n.apply({ getElementById: () => null });
});
