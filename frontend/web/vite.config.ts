import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import legacy from '@vitejs/plugin-legacy';

/**
 * Search engines & link previews, per environment (set by the deploy workflow):
 *  - prod (pizza-sosi): canonical pizza-sosi.co.il, indexable, sitemap.
 *  - anything else (dev): noindex everywhere, robots.txt blocks crawling.
 */
const PROJECT = process.env.FIREBASE_PROJECT_ID ?? '';
const IS_PROD = PROJECT === 'pizza-sosi';
const SITE = IS_PROD ? 'https://pizza-sosi.co.il' : 'https://pizza-sosi-dev.web.app';
const PAGES = ['/', '/terms', '/privacy', '/accessibility'];

/** Static facts about the restaurant for Google (opening hours are added at runtime from the live settings). */
const RESTAURANT = {
  '@context': 'https://schema.org',
  '@type': 'Restaurant',
  '@id': `${SITE}/#restaurant`,
  name: 'פיצה סוסי',
  alternateName: 'Pizza Sosi',
  url: `${SITE}/`,
  image: `${SITE}/social/og-image.jpg`,
  logo: `${SITE}/icons/apple-touch-icon.png`,
  telephone: '+972-54-888-0909',
  servesCuisine: ['פיצה', 'טוסטים', 'Pizza'],
  priceRange: '₪₪',
  acceptsReservations: false,
  hasMenu: `${SITE}/#menu`,
  address: { '@type': 'PostalAddress', streetAddress: 'רחוב חולון', addressLocality: 'דאלית אל-כרמל', addressCountry: 'IL' },
  geo: { '@type': 'GeoCoordinates', latitude: 32.69890, longitude: 35.05495 },
  hasMap: 'https://waze.com/ul/hsvbfj8whz',
  sameAs: [
    'https://www.instagram.com/pizza_sosi',
    'https://www.tiktok.com/@user2580740966133',
    'https://www.facebook.com/profile.php?id=61555600685159',
  ],
};

function seo(): Plugin {
  return {
    name: 'pizza-sosi-seo',
    transformIndexHtml(html) {
      const head = [
        `<link rel="canonical" href="${SITE}/" />`,
        `<meta property="og:url" content="${SITE}/" />`,
        IS_PROD ? '' : '<meta name="robots" content="noindex, nofollow" />',
        `<script type="application/ld+json">${JSON.stringify(RESTAURANT)}</script>`,
      ].join('\n    ');
      return html.replace('content="/social/og-image.jpg"', `content="${SITE}/social/og-image.jpg"`).replace('</head>', `    ${head}\n  </head>`);
    },
    generateBundle() {
      const robots = IS_PROD ? `User-agent: *\nAllow: /\nDisallow: /checkout\nDisallow: /order/\n\nSitemap: ${SITE}/sitemap.xml\n` : 'User-agent: *\nDisallow: /\n';
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robots });
      if (IS_PROD) {
        const today = new Date().toISOString().slice(0, 10);
        const urls = PAGES.map((p) => `  <url><loc>${SITE}${p}</loc><lastmod>${today}</lastmod></url>`).join('\n');
        this.emitFile({
          type: 'asset',
          fileName: 'sitemap.xml',
          source: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
        });
      }
    },
  };
}


/**
 * plugin-legacy guards the modern build with `import 'data:text/javascript,…'`. Our security policy
 * (rightly) doesn't allow data: scripts, so that import failed in EVERY browser and everyone silently got
 * the slow classic build. Same check, written inline instead of as a data: import.
 */
function legacyGuardWithoutDataUrl(): Plugin {
  const GUARD = /import\s*'data:text\/javascript,[^']*?if\(!import\.meta\.resolve\)throw Error\("import\.meta\.resolve not supported"\)';?/g;
  const INLINE = 'if(!import.meta.resolve)throw Error("import.meta.resolve not supported");';
  return {
    name: 'legacy-guard-without-data-url',
    enforce: 'post',
    generateBundle(_, bundle) {
      for (const f of Object.values(bundle)) {
        if (f.type === 'chunk' && !f.fileName.includes('-legacy')) f.code = f.code.replace(GUARD, INLINE);
      }
    },
    transformIndexHtml: { order: 'post', handler: (html) => html.replace(GUARD, INLINE) },
  };
}

export default defineConfig({
  plugins: [
    react(),
    seo(),
    // Older browsers too: TV browsers and Android TV WebViews (the in-store screen) are often years behind.
    // Browsers with modules (Chrome 64+) get a compiled-down build plus only the missing features;
    // anything older gets a fully transpiled fallback. Modern phones load exactly what they did before.
    legacy({
      targets: ['chrome >= 49', 'android >= 5', 'safari >= 10', 'firefox >= 52', 'samsung >= 5'],
      modernTargets: ['chrome >= 64', 'safari >= 12', 'firefox >= 67', 'edge >= 79', 'samsung >= 9'],
      modernPolyfills: true,
      renderLegacyChunks: true,
    }),
    legacyGuardWithoutDataUrl(),
  ],
  // Only VITE_PUBLIC_* variables may reach the browser bundle.
  envPrefix: 'VITE_PUBLIC_',
  build: { sourcemap: false, cssTarget: ['chrome61', 'safari12'] },
  server: { port: 5173 },
});
