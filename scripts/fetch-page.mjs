#!/usr/bin/env node
// Read one public page as Markdown through Nimble Extract, for pages that need JavaScript or
// refuse plain fetches. Usage: node scripts/fetch-page.mjs <https-url> [max-chars]
//
// Needs NIMBLE_API_KEY in the environment. Nimble reports "success" with empty markdown for
// client-rendered shells, so the length decides: render "auto" first, then a real browser that
// waits for the page when the first answer is too short. Some pages keep all their content in an
// <iframe srcdoc>, which the markdown leaves out, so the text of the returned HTML is the last resort.
import { pathToFileURL } from "node:url";

const ENDPOINT = "https://api.nimbleway.com/v2/extract";
const MIN_CHARS = 500;
const DEFAULT_MAX_CHARS = 40_000;
const TIMEOUT_MS = 90_000;

export const ATTEMPTS = [
  { label: "auto", params: { render: "auto" } },
  {
    label: "browser",
    params: { render: true, browser_actions: [{ wait: 3000 }] },
  },
];

export function parseUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`not a URL: ${raw}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error(`only http(s) URLs: ${raw}`);
  return url.href;
}

export function markdownOf(body) {
  const markdown = body?.data?.markdown;
  return typeof markdown === "string" ? markdown.trim() : "";
}

const ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
    if (code[0] !== "#") return ENTITIES[code.toLowerCase()] ?? match;
    const point =
      code[1].toLowerCase() === "x"
        ? parseInt(code.slice(2), 16)
        : parseInt(code.slice(1), 10);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
  });
}

// Visible text of an HTML document, one line per block, including documents nested in
// <iframe srcdoc="…"> (two levels at most).
export function htmlToText(html, depth = 0) {
  if (typeof html !== "string" || !html) return "";
  const nested = new Set();
  if (depth < 2) {
    for (const [, , srcdoc] of html.matchAll(/<iframe\b[^>]*?\ssrcdoc=(["'])([\s\S]*?)\1/gi)) {
      nested.add(htmlToText(decodeEntities(srcdoc), depth + 1));
    }
  }
  const own = decodeEntities(
    html
      .replace(/<iframe\b[\s\S]*?<\/iframe>/gi, "\n")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(
        /<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1>/gi,
        "",
      )
      .replace(/<[^>]+>/g, "\n"),
  );
  return [own, ...nested]
    .join("\n")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

// Tries each attempt in order and returns the first markdown long enough to be a real page.
// When none is, falls back to the text of the HTML those attempts returned.
export async function fetchPage(
  url,
  { apiKey, fetchImpl = fetch, minChars = MIN_CHARS } = {},
) {
  if (!apiKey) throw new Error("NIMBLE_API_KEY is not set");
  let best = { markdown: "", attempt: null, status: null };
  const keep = (markdown, attempt, status) => {
    if (markdown.length > best.markdown.length)
      best = { markdown, attempt, status };
  };
  const pages = [];
  const errors = [];
  for (const { label, params } of ATTEMPTS) {
    try {
      const res = await fetchImpl(ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ url, formats: ["markdown", "html"], ...params }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        errors.push(`${label}: HTTP ${res.status}`);
        continue;
      }
      const body = await res.json();
      const status = body.status_code ?? null;
      const markdown = markdownOf(body);
      keep(markdown, label, status);
      if (markdown.length >= minChars) return { ...best, errors };
      errors.push(`${label}: ${markdown.length} chars of markdown`);
      pages.push({ label, status, html: body?.data?.html });
    } catch (err) {
      errors.push(
        `${label}: ${err.name === "TimeoutError" ? "timeout" : err.message}`,
      );
    }
  }
  for (const { label, status, html } of pages.reverse()) {
    keep(htmlToText(html), `${label}, text of the HTML`, status);
    if (best.markdown.length >= minChars) break;
  }
  return { ...best, errors };
}

async function main() {
  const [rawUrl, rawMax] = process.argv.slice(2);
  if (!rawUrl) {
    console.error("usage: node scripts/fetch-page.mjs <https-url> [max-chars]");
    process.exit(2);
  }
  const url = parseUrl(rawUrl);
  const maxChars = Number(rawMax) > 0 ? Number(rawMax) : DEFAULT_MAX_CHARS;
  const { markdown, attempt, status, errors } = await fetchPage(url, {
    apiKey: process.env.NIMBLE_API_KEY,
  });
  if (markdown.length < MIN_CHARS) {
    console.error(
      `fetch-page: no usable content for ${url} (${errors.join("; ")})`,
    );
    if (markdown) console.log(markdown);
    process.exit(1);
  }
  console.error(
    `fetch-page: ${markdown.length} chars via ${attempt}, page status ${status ?? "unknown"}`,
  );
  console.log(
    markdown.length > maxChars
      ? `${markdown.slice(0, maxChars)}\n\n[cut at ${maxChars} of ${markdown.length} chars]`
      : markdown,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err) => {
    console.error(`fetch-page: ${err.message}`);
    process.exit(1);
  });
}
