// Checks the prerendered HTML in .next. Run after `npm run build`.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const WWW_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(WWW_ROOT, "../..");
const APP_DIR = path.join(WWW_ROOT, ".next/server/app");
const REPO_URL = "https://github.com/UndoBase/UndoLog";

if (!fs.existsSync(APP_DIR)) {
  throw new Error("No build output in .next/server/app. Run `npm run build` first.");
}

/** Map every prerendered page to its route: index.html is "/", docs/a.html is "/docs/a". */
function loadPages() {
  const pages = new Map();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".html") && !entry.name.startsWith("_")) {
        const rel = path.relative(APP_DIR, full).slice(0, -".html".length).split(path.sep).join("/");
        pages.set(rel === "index" ? "/" : `/${rel}`, fs.readFileSync(full, "utf-8"));
      }
    }
  };
  walk(APP_DIR);
  return pages;
}

const pages = loadPages();
const docsPages = [...pages].filter(([route]) => route.startsWith("/docs/"));

function hrefs(html) {
  return [...html.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)].map((m) => m[1].replaceAll("&amp;", "&"));
}

/** Every markdown page under docs/, as its site route (a README is its folder's page). */
function docsSourceRoutes() {
  const routes = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".md") && !entry.name.startsWith("_")) {
        const rel = path.relative(path.join(REPO_ROOT, "docs"), full).split(path.sep).join("/");
        if (rel === "README.md") continue; // the repository's docs index; /docs is its own page
        routes.push(`/docs/${rel.replace(/(^|\/)README\.md$/, "").replace(/\.md$/, "")}`);
      }
    }
  };
  walk(path.join(REPO_ROOT, "docs"));
  return routes;
}

function ids(html) {
  return new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
}

describe("built site", () => {
  it("prerenders the marketing pages and the docs", () => {
    for (const route of ["/", "/product", "/docs"]) {
      assert.ok(pages.has(route), `missing page ${route}`);
    }
    assert.ok(docsPages.length > 50, `expected the docs tree, found ${docsPages.length} pages`);
  });

  it("lists every docs page in the navigation, so each one is prerendered", () => {
    // Files starting with "_", like the ADR template, are unlisted on purpose.
    const missing = docsSourceRoutes().filter((route) => !pages.has(route));
    assert.deepEqual(missing, []);
  });

  it("links only to pages and anchors that exist", () => {
    const broken = [];
    for (const [route, html] of pages) {
      for (const href of hrefs(html)) {
        if (/^(?:[a-z]+:|\/\/)/i.test(href)) continue;
        const url = new URL(href, `http://site${route}`);
        const target = url.pathname.replace(/\/$/, "") || "/";
        const targetHtml = pages.get(target);
        if (targetHtml === undefined) {
          broken.push(`${route} -> ${href} (no such page)`);
        } else if (url.hash && !ids(targetHtml).has(decodeURIComponent(url.hash.slice(1)))) {
          broken.push(`${route} -> ${href} (no such anchor)`);
        }
      }
    }
    assert.deepEqual(broken, []);
  });

  it("sends links to repository files to GitHub, and those files exist", () => {
    const missing = [];
    let count = 0;
    for (const [route, html] of pages) {
      for (const href of hrefs(html)) {
        const match = href.match(/^https:\/\/github\.com\/UndoBase\/UndoLog\/(?:blob|tree)\/main\/([^#?]+)/);
        if (!match) continue;
        count += 1;
        if (!fs.existsSync(path.join(REPO_ROOT, decodeURIComponent(match[1])))) {
          missing.push(`${route} -> ${href}`);
        }
      }
    }
    assert.ok(count > 0, "expected links to repository files");
    assert.deepEqual(missing, []);
  });

  it("resolves a docs link that leaves docs/ to the file on GitHub", () => {
    // docs/contributing/release-process.md links to ../../SECURITY.md.
    const html = pages.get("/docs/contributing/release-process");
    assert.ok(html, "missing /docs/contributing/release-process");
    assert.ok(hrefs(html).includes(`${REPO_URL}/blob/main/SECURITY.md`));
  });

  it("resolves links from nested docs against the file's own directory", () => {
    // docs/reference/api/typescript-sdk.md links to ../../../sdks/undolog-ts/README.md.
    const html = pages.get("/docs/reference/api/typescript-sdk");
    assert.ok(html, "missing /docs/reference/api/typescript-sdk");
    assert.ok(hrefs(html).includes(`${REPO_URL}/blob/main/sdks/undolog-ts/README.md#mcp-server`));
  });

  it("sends a non-markdown file inside docs/ to GitHub instead of a missing page", () => {
    // docs/design/state-machine-verification.md links to state-machine.tla.
    const html = pages.get("/docs/design/state-machine-verification");
    assert.ok(html, "missing /docs/design/state-machine-verification");
    assert.ok(hrefs(html).includes(`${REPO_URL}/blob/main/docs/design/state-machine.tla`));
  });

  it("keeps heading ids unprefixed so in-page anchors work", () => {
    for (const [route, html] of docsPages) {
      assert.ok(!html.includes('id="user-content-'), `${route} has sanitizer-prefixed ids`);
    }
    const saga = pages.get("/docs/explanation/saga-pattern");
    assert.ok(ids(saga).has("the-problem"));
  });

  it("keeps both theme colors on highlighted docs code", () => {
    const html = pages.get("/docs/getting-started/quickstart");
    assert.match(html, /<span style="--shiki-dark:#[0-9A-Fa-f]{6};--shiki-light:#[0-9A-Fa-f]{6}"/);
  });

  it("applies the saved or requested theme before first paint", () => {
    const html = pages.get("/");
    assert.match(html, /<html[^>]*data-theme="dark"/);
    assert.ok(html.indexOf("undolog-theme") < html.indexOf("<body"), "theme script must run in <head>");
  });

  it("renders every language tab, with only the first one visible", () => {
    const html = pages.get("/");
    for (const file of ["agent.py", "agent.ts"]) {
      assert.ok(html.includes(`<span>${file}</span>`), `missing ${file} sample`);
    }
    const panels = [...html.matchAll(/<div role="tabpanel"[^>]*>/g)].map((m) => m[0]);
    assert.ok(panels.length >= 4, `expected the hero and install tabs, found ${panels.length} panels`);
    assert.ok(panels[0].includes('data-active="true"'), "first tab must be visible");
    assert.ok(panels[1].includes('data-active="false"'), "second tab must be hidden until selected");
  });

  it("stacks tab panels in one cell, so switching tabs never moves the page", () => {
    const html = pages.get("/");
    const groups = [...html.matchAll(/<div class="lang-tabs-panels">((?:(?!<div class="lang-tabs-list").)*)/gs)];
    const stacked = groups.reduce((n, g) => n + (g[1].match(/role="tabpanel"/g) ?? []).length, 0);
    const all = (html.match(/role="tabpanel"/g) ?? []).length;
    assert.ok(groups.length >= 2, "expected the hero and install tab groups");
    assert.equal(stacked, all);
    assert.ok(!/role="tabpanel"[^>]*\shidden/.test(html), "panels must not use the hidden attribute");
  });
});
