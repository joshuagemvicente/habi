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

/** Absolute URL for a site path. Home keeps a trailing slash. */
export function absoluteUrl(path: string) {
  if (path === "/" || path === "") return `${siteUrl}/`;
  return `${siteUrl}${path.startsWith("/") ? path : `/${path}`}`;
}

/** The head tags of a page and its link preview. Previews need an absolute image URL. */
export const pageMeta = (page: {
  title: string;
  description?: string;
  imageUrl: string;
  path: string;
}) => {
  const url = absoluteUrl(page.path);

  return {
    meta: [
      { title: page.title },
      { name: "description", content: page.description ?? siteDescription },
      { property: "og:title", content: page.title },
      {
        property: "og:description",
        content: page.description ?? siteDescription,
      },
      { property: "og:url", content: url },
      { property: "og:image", content: siteUrl + page.imageUrl },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [{ rel: "canonical", href: url }],
  };
};

/** JSON-LD for the home page. Facts are limited to the repo, docs, and site. */
export const homeJsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": `${siteUrl}/#organization`,
      name: appName,
      url: `${siteUrl}/`,
      sameAs: [habiRepoUrl],
    },
    {
      "@type": "SoftwareSourceCode",
      "@id": `${siteUrl}/#software`,
      name: appName,
      description: siteDescription,
      url: `${siteUrl}/`,
      codeRepository: habiRepoUrl,
      programmingLanguage: "TypeScript",
      runtimePlatform: "macOS, Linux",
      license: "https://opensource.org/licenses/MIT",
      author: {
        "@type": "Person",
        name: "Joshua Gem Vicente",
      },
      publisher: { "@id": `${siteUrl}/#organization` },
    },
  ],
};
