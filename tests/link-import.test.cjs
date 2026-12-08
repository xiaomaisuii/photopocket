const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

const context = vm.createContext({ URL });
for (const file of ["media.js", "link-import.js"]) {
  vm.runInContext(readFileSync(`extension/${file}`, "utf8"), context);
}

const parse = (input, options) => JSON.parse(JSON.stringify(context.PhotoPocketLinkImport.parse(input, options)));

test("deduplicates permalinks by shortcode across host, path and tracking variations", () => {
  assert.deepEqual(parse([
    "\uFEFF https://www.instagram.com/reel/AbC12/?igsh=sample ",
    "https://instagram.com/p/AbC12/#fragment",
    "https://www.instagram.com/artist/reels/AbC12",
    "https://instagram.com/p/abc12",
    ""
  ].join("\r\n")), {
    entries: [{ code: "AbC12", kind: "reel" }, { code: "abc12", kind: "post" }],
    duplicates: 2,
    invalid: 0
  });
});

test("reads complete CSV fields across quoted commas, escaped quotes and newlines", () => {
  assert.deepEqual(parse([
    "\uFEFFname,url,source",
    '"Favorites, with ""quotes""","https://www.instagram.com/p/Photo-1/?label=a,b",',
    '"notes on two lines',
    'https://instagram.com/p/NoteLink/",https://instagram.com/reel/Reel_2/,value',
    '"other","https://instagram.com/p/Photo-1/",'
  ].join("\r\n"), { csv: true }), {
    entries: [{ code: "Photo-1", kind: "post" }, { code: "Reel_2", kind: "reel" }],
    duplicates: 1,
    invalid: 0
  });
});

test("rejects lookalike domains and invalid Instagram permalinks", () => {
  assert.deepEqual(parse([
    "https://www.instagram.com.evil.example/p/Lookalike/",
    "https://evil.example@instagram.com/p/Credentials/",
    "https://instagram.com@evil.example/p/Lookalike/",
    "https://instagram.com:8443/p/Port/",
    "http://instagram.com/p/Insecure/",
    "https:instagram.com/p/MissingSlashes/",
    "https://instagram.com\\p\\Backslashes",
    "https://instagram.com/p/Has Space/",
    "https://instagram.com/p/Has\tTab/",
    "https://instagram.com/stories/owner/",
    "https://instagram.com/p/MissingEnd/extra",
    "/p/Relative/",
    "arbitrary text"
  ].join("\n")), { entries: [], duplicates: 0, invalid: 13 });
});

test("retains valid CSV links and counts malformed link fields", () => {
  assert.deepEqual(parse([
    "url,notes",
    '"https://instagram.com.evil.example/p/Deceptive/",text',
    "https://instagram.com/p/OK/,text",
    '"https://instagram.com/p/Unclosed/'
  ].join("\n"), { csv: true }), {
    entries: [{ code: "OK", kind: "post" }],
    duplicates: 0,
    invalid: 2
  });
});
