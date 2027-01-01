// @ts-check
import { defineConfig } from 'astro/config';
import sitemapLastmod from './scripts/sitemap-lastmod.mjs';

// https://astro.build/config
export default defineConfig({
  site: 'https://realestatefastpass.com',
  integrations: [sitemapLastmod()],
});
