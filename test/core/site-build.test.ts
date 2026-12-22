import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(import.meta.dir, "../..");
const distDir = join(repoRoot, "site/dist");

const expectedAssets = [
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
  "install.sh",
  "uninstall.sh",
];

describe("habicli.cc static site build", () => {
  test("builds site/dist with all static assets and exact copies of root install/uninstall scripts", async () => {
    const proc = Bun.spawn(["bun", join(repoRoot, "scripts/build-site.ts")], {
      cwd: repoRoot,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    expect(code, stderr).toBe(0);

    for (const asset of expectedAssets) {
      expect(existsSync(join(distDir, asset)), `missing ${asset} in site/dist`).toBe(true);
    }

    // Single source of truth: dist scripts must byte-match root scripts.
    for (const script of ["install.sh", "uninstall.sh"]) {
      const rootBuf = readFileSync(join(repoRoot, script));
      const distBuf = readFileSync(join(distDir, script));
      expect(distBuf.equals(rootBuf), `${script} drifted between root and site/dist`).toBe(true);
    }
  });

  test("index.html contains valid SEO, Open Graph, Twitter, and JSON-LD metadata without duplicates", () => {
    const html = readFileSync(join(distDir, "index.html"), "utf8");

    expect(html.match(/<title>/g)?.length).toBe(1);
    expect(html.match(/name="description"/g)?.length).toBe(1);
    expect(html.match(/rel="canonical"/g)?.length).toBe(1);

    expect(html).toContain('<link rel="canonical" href="https://habicli.cc/" />');
    expect(html).toContain('<meta property="og:url" content="https://habicli.cc/" />');
    expect(html).toContain('<meta property="og:image" content="https://habicli.cc/og-image.png" />');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(html).toContain('<meta name="twitter:image" content="https://habicli.cc/og-image.png" />');

    const jsonLdMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    expect(jsonLdMatch).not.toBeNull();
    const schema = JSON.parse(jsonLdMatch![1]!);
    expect(schema["@type"]).toBe("SoftwareApplication");
    expect(schema.name).toBe("habi");
    expect(schema.url).toBe("https://habicli.cc/");
  });

  test("_headers serves install.sh and uninstall.sh as text/plain UTF-8", () => {
    const headers = readFileSync(join(distDir, "_headers"), "utf8");
    expect(headers).toMatch(/\/install\.sh\s+Content-Type:\s*text\/plain;\s*charset=utf-8/);
    expect(headers).toMatch(/\/uninstall\.sh\s+Content-Type:\s*text\/plain;\s*charset=utf-8/);
  });

  test("og-image.png is a valid 1200x630 PNG", () => {
    const png = readFileSync(join(distDir, "og-image.png"));
    // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
    expect(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    // IHDR width and height at bytes 16..23 (big-endian uint32)
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
  });
});
