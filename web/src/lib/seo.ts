import { execFileSync } from "node:child_process";
import { docsLlms, source } from "@/lib/source";
import { absoluteUrl } from "@/lib/shared";

function findRepoRoot() {
  try {
    const top = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: process.cwd(),
      encoding: "utf8",
    }).trim();
    if (top) return top;
  } catch {
    // The static build still runs from the website or repo directory.
  }

  return process.cwd();
}

const repoRoot = findRepoRoot();

export const llmsSummary = `# Habi

Habi is an open-source alpha terminal application that runs coding agents already installed on your computer. It runs Claude Code, Codex, OpenCode, Gemini CLI, Antigravity, and Pi in threads, with approvals and delegation between agents. Install with \`curl -fsSL https://habicli.cc/install.sh | bash\`.
`;

export const robotsTxt = `User-agent: *
Allow: /

Sitemap: https://habicli.cc/sitemap.xml
`;

function gitLastModified(paths: string[]) {
  try {
    const stamp = execFileSync(
      "git",
      ["log", "-1", "--format=%cI", "--", ...paths],
      { cwd: repoRoot, encoding: "utf8" },
    ).trim();
    return stamp ? new Date(stamp) : undefined;
  } catch {
    return undefined;
  }
}

function formatLastmod(date: Date | undefined) {
  return (date ?? new Date()).toISOString().slice(0, 10);
}

function escapeXml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function pageLastmod(page: { path: string; data: { lastModified?: Date } }) {
  return (
    page.data.lastModified ?? gitLastModified([`web/content/docs/${page.path}`])
  );
}

/** Sitemap of the home page, /docs, and every docs page from the content source. */
export function buildSitemapXml() {
  const pages = source.getPages();
  const docsLastmods = pages
    .map((page) => pageLastmod(page)?.getTime())
    .filter((value): value is number => value !== undefined);
  const homeLastmod =
    gitLastModified([
      "web/src/routes/index.tsx",
      "web/src/lib/shared.ts",
      "web/content/docs",
    ]) ??
    (docsLastmods.length > 0 ? new Date(Math.max(...docsLastmods)) : undefined);

  const urls = [
    { loc: absoluteUrl("/"), lastmod: homeLastmod },
    ...pages.map((page) => ({
      loc: absoluteUrl(page.url),
      lastmod: pageLastmod(page),
    })),
  ];

  const body = urls
    .map(
      (url) => `  <url>
    <loc>${escapeXml(url.loc)}</loc>
    <lastmod>${formatLastmod(url.lastmod)}</lastmod>
  </url>`,
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${body}
</urlset>
`;
}

export function htmlPathFromMarkdownPath(pathname: string) {
  if (!pathname.endsWith(".md")) return;
  const htmlPath = pathname.slice(0, -3).replace(/(.)\/$/, "$1");
  if (htmlPath === "/docs" || htmlPath.startsWith("/docs/")) return htmlPath;
}

export function canonicalLinkHeader(htmlPath: string) {
  return `<${absoluteUrl(htmlPath)}>; rel="canonical"`;
}

/** Serve a docs Markdown file and point crawlers at the matching HTML page. */
export async function serveDocsMarkdown(pathname: string) {
  const response = await docsLlms.serve(pathname);
  if (!response) return new Response(null, { status: 404 });

  const htmlPath = htmlPathFromMarkdownPath(pathname);
  if (!htmlPath) return response;

  const headers = new Headers(response.headers);
  headers.set("Link", canonicalLinkHeader(htmlPath));
  return new Response(response.body, {
    status: response.status,
    headers,
  });
}

export async function serveLlmsTxt(pathname: string) {
  const response = await docsLlms.serve(pathname);
  if (!response) return new Response(null, { status: 404 });

  const index = await response.text();
  return new Response(`${llmsSummary}\n${index}`, {
    headers: response.headers,
  });
}
