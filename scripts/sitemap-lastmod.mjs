import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const sha = (value) => createHash("sha256").update(value).digest("hex");

export function todayET() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}

/** Hash rendered main content plus the page's search title and description.
 * Ignore styling, build-generated scope attributes and insignificant whitespace. */
export function pageHash(html, outDir) {
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  if (!main) throw new Error("Sitemap page has no <main> element");

  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? "";
  const title = head.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "";
  const description = (head.match(/<meta\b[^>]*>/gi) ?? [])
    .find((tag) => /\bname=["']description["']/i.test(tag)) ?? "";

  let content = main[1]
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<link\b[^>]*\brel=["']stylesheet["'][^>]*>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s+data-astro-cid-[\w-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g, "");

  // Include the actual media and scripts a page uses, while ignoring generated
  // filename changes. A replacement image at the same public URL also counts.
  const assets = {};
  content = content.replace(/(["'(])(\/_astro\/[^"'()\s,<>]+|\/[^"'()\s,<>]+\.(?:png|jpe?g|webp|gif|svg|avif|mp4|webm|pdf|js|mjs)(?:\?[^"'()\s,<>]*)?)(?=["')\s,])/gi,
    (full, before, asset) => {
      const clean = asset.split("?")[0];
      if (/\.css$/i.test(clean)) return full;
      let file;
      try { file = path.join(outDir, decodeURIComponent(clean)); } catch { return full; }
      if (!file.startsWith(outDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return full;
      const digest = sha(fs.readFileSync(file));
      if (clean.startsWith("/_astro/")) {
        return before + "_astro-content:" + digest;
      }
      assets[clean] = digest;
      return full;
    });

  content = content.replace(/\s+/g, " ").replace(/>\s+</g, "><").trim();
  return sha(JSON.stringify({ title: title.replace(/\s+/g, " ").trim(), description, content, assets }));
}

/** @returns {import('astro').AstroIntegration} */
export default function sitemapLastmod() {
  let root;
  return {
    name: "sitemap-lastmod",
    hooks: {
      "astro:config:done": ({ config }) => { root = fileURLToPath(config.root); },
      "astro:build:done": ({ dir, logger }) => {
        const outDir = fileURLToPath(dir).replace(/[\\/]$/, "");
        const sitemapPath = path.join(outDir, "sitemap.xml");
        const manifestPath = path.join(root, "sitemap-lastmod.json");
        const original = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, "utf8") : "{}";
        /** @type {Record<string, {hash: string, lastmod: string}>} */
        const previous = JSON.parse(original);
        /** @type {Record<string, {hash: string, lastmod: string}>} */
        const next = {};
        const today = todayET();
        const changed = [];
        const xml = fs.readFileSync(sitemapPath, "utf8");

        const updated = xml.replace(/<url><loc>(.*?)<\/loc><lastmod>(.*?)<\/lastmod><\/url>/g,
          (_full, loc, _initialDate) => {
            const pathname = decodeURIComponent(new URL(loc.replaceAll("&amp;", "&")).pathname);
            const relative = pathname.replace(/^\/+/, "");
            const candidates = pathname.endsWith("/")
              ? [path.join(outDir, relative, "index.html")]
              : [path.join(outDir, relative), path.join(outDir, relative + ".html"), path.join(outDir, relative, "index.html")];
            const file = candidates.find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
            if (!file) throw new Error("Missing built page for sitemap URL " + loc);

            let hash = pageHash(fs.readFileSync(file, "utf8"), outDir);
            // Production enables this signup section; plain local builds omit it.
            // Track the component itself so alternating builds don't change the date,
            // while edits to the signup content still do.
            if (pathname === "/licensing-checklist/") {
              const html = fs.readFileSync(file, "utf8").replace(
                /<section\b[^>]*\bid="email-checklist"[^>]*>[\s\S]*?<\/section>/i, "");
              const component = path.join(root, "src", "components", "ChecklistSignup.astro");
              hash = sha(pageHash(html, outDir) + (fs.existsSync(component) ? fs.readFileSync(component, "utf8") : ""));
            }
            const old = previous[pathname];
            let lastmod;
            if (old) {
              lastmod = old.lastmod;
              if (old.hash !== hash) {
                lastmod = today;
                changed.push(pathname);
              }
            } else {
              // New pages are dated today. On initial setup, seed the manifest first.
              lastmod = today;
              changed.push(pathname);
            }
            next[pathname] = { hash, lastmod };
            return "<url><loc>" + loc + "</loc><lastmod>" + lastmod + "</lastmod></url>";
          });

        if (!Object.keys(next).length) throw new Error("No sitemap URLs were processed");
        fs.writeFileSync(sitemapPath, updated);
        const serialized = JSON.stringify(next, null, 2) + "\n";
        // Preview deployments must not rewrite the baseline.
        if (process.env.VERCEL_ENV !== "preview" && serialized !== original) {
          fs.writeFileSync(manifestPath, serialized);
        }
        logger.info(changed.length
          ? "Sitemap lastmod updated: " + changed.join(", ")
          : "Sitemap lastmod: no page content changed");
      },
    },
  };
}
