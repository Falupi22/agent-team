import test from "node:test";
import assert from "node:assert/strict";
import { DICT, LANGS, tr, clientDict, isLang } from "./i18n.mjs";

const vars = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
const HEBREW = /[\u0590-\u05FF]/;
const KEEP_HEBREW_IN_EN = new Set(["ui.lang.button"]); // the button names the OTHER language

test("every language has every key, with the same {placeholders}", () => {
  const keys = Object.keys(DICT.en);
  for (const lang of LANGS) {
    assert.deepEqual(Object.keys(DICT[lang]).filter((k) => !(k in DICT.en)), [], `${lang} has keys English lacks`);
    for (const k of keys) {
      assert.ok(k in DICT[lang], `${lang} is missing ${k}`);
      assert.equal(vars(DICT[lang][k]), vars(DICT.en[k]), `placeholders differ in ${lang}:${k}`);
      assert.ok(DICT[lang][k].trim().length > 0, `${lang}:${k} is empty`);
    }
  }
});

test("English text contains no Hebrew; Hebrew text is Hebrew (except ids, numbers and symbols)", () => {
  for (const [k, v] of Object.entries(DICT.en)) if (!KEEP_HEBREW_IN_EN.has(k)) assert.ok(!HEBREW.test(v), `Hebrew in English text: ${k}`);
  const latinOnly = new Set(["ui.lang.button", "ui.title.en"]);
  for (const [k, v] of Object.entries(DICT.he)) {
    if (latinOnly.has(k) || /^ui\.(sound|notify)$/.test(k) && false) continue;
    // long sentences must contain Hebrew; short technical labels may not
    if (v.length > 25 && !k.startsWith("ui.add.prompt")) assert.ok(HEBREW.test(v), `Hebrew text without Hebrew: ${k}`);
  }
});

test("tr: variables, fallback to English, unknown key returns the key", () => {
  assert.equal(tr("en", "ui.unread", { n: 3 }), "3 unread messages");
  assert.equal(tr("he", "ui.unread", { n: 3 }), "3 הודעות שלא נקראו");
  assert.equal(tr("xx", "ui.stop"), "Stop", "unknown language falls back to English");
  assert.equal(tr("en", "no.such.key"), "no.such.key");
  assert.equal(tr("en", "ui.unread", {}), "{n} unread messages", "a missing variable is left visible, not 'undefined'");
});

test("clientDict: only ui.* keys, in the requested language", () => {
  const he = clientDict("he");
  assert.ok(Object.keys(he).every((k) => k.startsWith("ui.")));
  assert.equal(he["ui.stop"], "עצור");
  assert.equal(clientDict("en")["ui.stop"], "Stop");
  assert.ok(isLang("he") && isLang("en") && !isLang("fr") && !isLang(undefined));
});

test("every built-in agent has a name and a description in the UI dictionary", () => {
  for (const id of ["room", "lead", "developer", "test-runner", "legal-advisor", "financial-advisor", "lead-scout", "marketing-advisor", "sales-advisor"])
    for (const lang of LANGS) { assert.ok(DICT[lang]["ui.agent." + id], `${lang} name ${id}`); assert.ok(DICT[lang]["ui.agent." + id + ".sub"], `${lang} sub ${id}`); }
});
