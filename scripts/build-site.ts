// Builds the static Cloudflare Pages bundle in site/dist from site/ plus root install.sh and uninstall.sh.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const siteDir = join(root, "site");
const distDir = join(siteDir, "dist");

const staticFiles = [
  "index.html",
  "styles.css",
  "app.js",
  "favicon.svg",
  "og-image.svg",
  "og-image.png",
  "robots.txt",
  "sitemap.xml",
  "_headers",
  "_redirects",
];

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

for (const file of staticFiles) {
  const src = join(siteDir, file);
  if (!existsSync(src)) {
    throw new Error(`Missing required site asset: ${src}`);
  }
  cpSync(src, join(distDir, file));
}

// Single source of truth: copy root install.sh and uninstall.sh into site/dist so
// https://habicli.cc/install.sh and https://habicli.cc/uninstall.sh never drift.
for (const script of ["install.sh", "uninstall.sh"]) {
  cpSync(join(root, script), join(distDir, script));
}

console.log(`Built habicli.cc site into ${distDir}`);
