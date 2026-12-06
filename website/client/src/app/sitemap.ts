import type { MetadataRoute } from 'next';
import { PAGES, SITE } from '../utils/site.util.ts';

export default function sitemap(): MetadataRoute.Sitemap {
  return PAGES.map((path) => ({ url: `${SITE.url}${path === '/' ? '' : path}`, changeFrequency: 'monthly', priority: path === '/' ? 1 : 0.7 }));
}
