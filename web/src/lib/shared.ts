import { createGetUrl } from 'fumadocs-core/source';

export const appName = 'Habi';
export const docsRoute = '/docs';
export const docsImageRoute = '/og/docs';

export const habiRepoUrl = 'https://github.com/joshuagemvicente/habi';

const getImageUrl = createGetUrl(docsImageRoute);

export function getPageImageUrl(page: { slugs: string[]; locale?: string }) {
  const segments = [...page.slugs, 'image.webp'];

  return { segments, url: getImageUrl(segments, page.locale) };
}
