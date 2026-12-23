import { createGetUrl } from "fumadocs-core/source";

export const appName = "Habi";
export const docsRoute = "/docs";
export const docsImageRoute = "/og/docs";

export const siteUrl = "https://habicli.cc";
export const siteTagline = "Your coding agents. One terminal.";
export const siteDescription =
  "Run Claude Code, Codex, OpenCode, and other agents in threads, with approvals and delegation in one terminal.";
export const homeImageUrl = "/og/home.png";

export const habiRepoUrl = "https://github.com/joshuagemvicente/habi";

const getImageUrl = createGetUrl(docsImageRoute);

export function getPageImageUrl(page: { slugs: string[]; locale?: string }) {
  const segments = [...page.slugs, "image.png"];

  return { segments, url: getImageUrl(segments, page.locale) };
}

/** The head tags of a page and its link preview. Previews need an absolute image URL. */
export const pageMeta = (page: {
  title: string;
  description?: string;
  imageUrl: string;
}) => [
  { title: page.title },
  { name: "description", content: page.description ?? siteDescription },
  { property: "og:title", content: page.title },
  { property: "og:description", content: page.description ?? siteDescription },
  { property: "og:image", content: siteUrl + page.imageUrl },
  { name: "twitter:card", content: "summary_large_image" },
];
