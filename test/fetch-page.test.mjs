import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeEntities, fetchPage, htmlToText, parseUrl } from "../scripts/fetch-page.mjs";

const LONG = "Chương trình thực tập. ".repeat(40);

// Fake Nimble: answers each call with the next body and records what was asked.
const nimble = (...bodies) => {
  const calls = [];
  const fetchImpl = async (_endpoint, init) => {
    calls.push(JSON.parse(init.body));
    const body = bodies[calls.length - 1];
    if (body instanceof Error) throw body;
    if (typeof body === "number") return { ok: false, status: body };
    return { ok: true, status: 200, json: async () => body };
  };
  return { calls, fetchImpl };
};
const page = (markdown, html = "") => ({ status: "success", status_code: 200, data: { markdown, html } });

test("parseUrl accepts http(s) only", () => {
  assert.equal(parseUrl("https://example.com/a b"), "https://example.com/a%20b");
  assert.throws(() => parseUrl("file:///etc/passwd"), /only http/);
  assert.throws(() => parseUrl("not a url"), /not a URL/);
});

test("decodeEntities handles named and numeric entities", () => {
  assert.equal(decodeEntities("&lt;p&gt;T&#237;n &amp; &quot;h&#x1ECD;c&quot;&nbsp;b&#7893;ng&unknown;"), '<p>Tín & "học" bổng&unknown;');
});

test("htmlToText drops scripts and reads iframe srcdoc", () => {
  const inner = "<html><head><title>x</title></head><body><h1>E-GEN 2026</h1><p>01/12 - 31/12/2026</p><script>evil()</script></body></html>";
  const outer = `<html><head><title>Shell</title></head><body><iframe srcdoc="${inner.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")}"></iframe><p>Footer</p></body></html>`;
  assert.equal(htmlToText(outer), "Footer\nE-GEN 2026\n01/12 - 31/12/2026");
  assert.equal(htmlToText(undefined), "");
});

test("fetchPage stops at the first long markdown", async () => {
  const { calls, fetchImpl } = nimble(page(LONG));
  const result = await fetchPage("https://example.com/", { apiKey: "k", fetchImpl });
  assert.equal(result.attempt, "auto");
  assert.equal(result.markdown, LONG.trim());
  assert.equal(calls.length, 1);
  assert.equal(calls[0].render, "auto");
});

test("fetchPage retries in a browser when the markdown is empty", async () => {
  const { calls, fetchImpl } = nimble(page("", "<p>shell</p>"), page(LONG));
  const result = await fetchPage("https://example.com/", { apiKey: "k", fetchImpl });
  assert.equal(result.attempt, "browser");
  assert.equal(calls[1].render, true);
  assert.deepEqual(calls[1].browser_actions, [{ wait: 3000 }]);
});

test("fetchPage falls back to the text of the rendered HTML", async () => {
  const html = `<body><iframe srcdoc="&lt;p&gt;${LONG}&lt;/p&gt;"></iframe></body>`;
  const { fetchImpl } = nimble(page("", "<p>shell</p>"), page("", html));
  const result = await fetchPage("https://example.com/", { apiKey: "k", fetchImpl });
  assert.equal(result.attempt, "browser, text of the HTML");
  assert.equal(result.markdown, LONG.trim());
});

test("fetchPage reports errors and returns nothing when every attempt fails", async () => {
  const { fetchImpl } = nimble(402, new Error("boom"));
  const result = await fetchPage("https://example.com/", { apiKey: "k", fetchImpl });
  assert.equal(result.markdown, "");
  assert.deepEqual(result.errors, ["auto: HTTP 402", "browser: boom"]);
});

test("fetchPage needs a key", async () => {
  await assert.rejects(fetchPage("https://example.com/", {}), /NIMBLE_API_KEY/);
});
