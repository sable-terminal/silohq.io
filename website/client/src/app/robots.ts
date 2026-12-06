import type { MetadataRoute } from 'next';
import { SITE } from '../utils/site.util.ts';

export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: '*', allow: '/' }, sitemap: `${SITE.url}/sitemap.xml` };
}
