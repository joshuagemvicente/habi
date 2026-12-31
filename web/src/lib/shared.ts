import { createGetUrl } from "fumadocs-core/source";

export const appName = "Habi";
export const docsRoute = "/docs";
export const docsImageRoute = "/og/docs";

export const siteUrl = "https://habicli.cc";
export const siteTagline = "Your coding agents. One terminal.";
export const siteDescription =
  "Habi is an open-source terminal app that runs Claude Code, Codex, OpenCode, Gemini CLI, Antigravity, and Pi in threads, with approvals and delegation.";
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
  /** ISO date of the last change. Makes the page an article. */
  modified?: string;
}) => {
  const url = absoluteUrl(page.path);
  const description = page.description ?? siteDescription;

  return {
    meta: [
      { title: page.title },
      { name: "description", content: description },
      // Search results can show the full snippet and the large preview image.
      {
        name: "robots",
        content: "index, follow, max-snippet:-1, max-image-preview:large",
      },
      { property: "og:type", content: page.modified ? "article" : "website" },
      { property: "og:site_name", content: appName },
      { property: "og:title", content: page.title },
      { property: "og:description", content: description },
      { property: "og:url", content: url },
      { property: "og:image", content: siteUrl + page.imageUrl },
      // The size of every card that og.tsx makes.
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: page.title },
      ...(page.modified
        ? [{ property: "article:modified_time", content: page.modified }]
        : []),
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [{ rel: "canonical", href: url }],
  };
};

const organization = {
  "@type": "Organization",
  "@id": `${siteUrl}/#organization`,
  name: appName,
  url: `${siteUrl}/`,
  sameAs: [habiRepoUrl],
};

const website = {
  "@type": "WebSite",
  "@id": `${siteUrl}/#website`,
  name: appName,
  alternateName: ["habi", "habicli", "Habi CLI"],
  url: `${siteUrl}/`,
  description: siteDescription,
  inLanguage: "en",
  publisher: { "@id": organization["@id"] },
};

const author = { "@type": "Person", name: "Joshua Gem Vicente" };
const license = "https://opensource.org/licenses/MIT";

/** JSON-LD for the home page. Facts are limited to the repo, docs, and site. */
export const homeJsonLd = (faq: { q: string; a: string }[]) => ({
  "@context": "https://schema.org",
  "@graph": [
    organization,
    website,
    {
      "@type": "SoftwareApplication",
      "@id": `${siteUrl}/#app`,
      name: appName,
      description: siteDescription,
      url: `${siteUrl}/`,
      applicationCategory: "DeveloperApplication",
      operatingSystem: "macOS, Linux",
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      isAccessibleForFree: true,
      license,
      installUrl: absoluteUrl(`${docsRoute}/installation`),
      screenshot: `${siteUrl}/media/habi-terminal.png`,
      author,
      publisher: { "@id": organization["@id"] },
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
      license,
      targetProduct: { "@id": `${siteUrl}/#app` },
      author,
      publisher: { "@id": organization["@id"] },
    },
    {
      "@type": "FAQPage",
      "@id": `${siteUrl}/#faq`,
      mainEntity: faq.map(({ q, a }) => ({
        "@type": "Question",
        name: q,
        acceptedAnswer: { "@type": "Answer", text: a },
      })),
    },
  ],
});

/** JSON-LD for a docs page: the article, and its place in the site. */
export const docsJsonLd = (page: {
  title: string;
  description?: string;
  url: string;
  imageUrl: string;
  modified?: string;
}) => {
  const url = absoluteUrl(page.url);
  const crumbs = [
    { name: appName, item: `${siteUrl}/` },
    { name: "Docs", item: absoluteUrl(docsRoute) },
    ...(page.url === docsRoute ? [] : [{ name: page.title, item: url }]),
  ];

  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "TechArticle",
        "@id": `${url}#article`,
        headline: page.title,
        description: page.description,
        url,
        mainEntityOfPage: url,
        image: siteUrl + page.imageUrl,
        dateModified: page.modified,
        inLanguage: "en",
        // Whole nodes: a page's data must make sense without the home page.
        isPartOf: website,
        about: {
          "@type": "SoftwareApplication",
          name: appName,
          url: `${siteUrl}/`,
        },
        author,
        publisher: organization,
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: crumbs.map((crumb, i) => ({
          "@type": "ListItem",
          position: i + 1,
          ...crumb,
        })),
      },
    ],
  };
};
