import { execFileSync } from "node:child_process";
import { docsLlms, source } from "@/lib/source";
import { absoluteUrl, habiRepoUrl, siteUrl } from "@/lib/shared";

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

/** The fact sheet at the top of /llms.txt: what an answer engine needs before it reads the docs. */
export const llmsSummary = `# Habi

> Habi is an open-source terminal application (TUI) that runs the coding agents already installed on your computer. It runs Claude Code, Codex, Antigravity, Gemini CLI, OpenCode, and Pi in threads, with approvals and delegation between agents.

- Install: \`curl -fsSL ${siteUrl}/install.sh | bash\`. Then run \`habi\` in a project and press \`Ctrl+N\` to start a thread.
- Systems: macOS and Linux, on ARM64 or x86-64. Native Windows is not tested.
- Price and license: free and open source, MIT license. Habi is alpha software.
- Accounts: Habi does not call a model API. Each agent supplies its own model, tools, and account.
- Source code: ${habiRepoUrl}
- All docs in one file: ${siteUrl}/llms-full.txt
- Each docs page is also available as Markdown: add \`.md\` to its URL.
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

  // One top heading for the file, and links that work outside of this site.
  const index = (await response.text())
    .replace(/^# /m, "## ")
    .replaceAll("](/", `](${siteUrl}/`);
  return new Response(`${llmsSummary}\n${index}`, {
    headers: response.headers,
  });
}
