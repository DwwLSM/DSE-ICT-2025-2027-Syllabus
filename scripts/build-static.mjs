/**
 * Cross-Platform Static Build Orchestrator (`npm run build:static`)
 *
 * Steps:
 * 1. Compile server validator/content sources (`npm run build:server`)
 * 2. Ingest & validate private/local question bank -> `build-static-public/`
 * 3. Build static Vite SPA (`VITE_STATIC_MODE=true`) -> `dist/static/`
 * 4. Emit GitHub Pages SPA `404.html`, `.nojekyll`, optional `CNAME`, optional `ads.txt`,
 *    plus `robots.txt` and `sitemap.xml` for search-engine and AdSense crawlability.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DIST_STATIC = path.resolve(ROOT, 'dist/static');

function run(command, args, extraEnv = {}) {
  const res = spawnSync(command, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...extraEnv },
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

function normalizeBasePath(raw) {
  if (!raw || raw.trim() === '') return '/';
  let b = raw.trim();
  if (!b.startsWith('/')) b = `/${b}`;
  if (!b.endsWith('/')) b = `${b}/`;
  return b;
}

function normalizeCname(raw) {
  if (!raw || raw.trim() === '') return '';
  return raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .trim();
}

function deriveAdsTxtContent() {
  const explicit = (process.env.ADS_TXT_CONTENT ?? process.env.VITE_ADS_TXT_CONTENT ?? '').trim();
  if (explicit) {
    return `${explicit.replace(/\\n/g, '\n').trimEnd()}\n`;
  }
  const clientId = (process.env.VITE_ADSENSE_CLIENT_ID ?? process.env.ADSENSE_CLIENT_ID ?? '').trim();
  if (clientId) {
    const pubId = clientId.replace(/^ca-/i, '');
    if (/^pub-\d{8,}$/i.test(pubId)) {
      return `google.com, ${pubId}, DIRECT, f08c47fec0942fa0\n`;
    }
  }
  return null;
}

// 1. Build server modules used by content bundler
run('npm', ['run', 'build:server']);

// 2. Bundle and validate question bank + sql-wasm-browser.wasm
run('node', ['scripts/bundle-static-content.mjs']);

// 3. Build Vite static bundle (custom CNAME automatically uses root base path '/')
const cname = normalizeCname(process.env.PAGES_CNAME);
const basePath = cname ? '/' : normalizeBasePath(process.env.VITE_BASE_PATH);

run('npx', ['vite', 'build', '--config', 'client/vite.config.ts'], {
  VITE_STATIC_MODE: 'true',
  VITE_BASE_PATH: basePath,
});

// 4. Write GitHub Pages SPA fallback 404.html preserving base path
const redirect404Html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Redirecting — HKDSE ICT Studio</title>
    <script>
      (function () {
        var base = ${JSON.stringify(basePath)};
        var full = window.location.pathname || '/';
        var rel = full;
        if (base !== '/' && full.indexOf(base) === 0) {
          rel = '/' + full.slice(base.length);
        }
        if (!rel.startsWith('/')) rel = '/' + rel;
        var target = base + '?p=' + encodeURIComponent(rel + (window.location.search || ''));
        window.location.replace(target);
      })();
    </script>
  </head>
  <body></body>
</html>
`;
fs.writeFileSync(path.join(DIST_STATIC, '404.html'), redirect404Html, 'utf8');
fs.writeFileSync(path.join(DIST_STATIC, '.nojekyll'), '', 'utf8');

if (cname) {
  fs.writeFileSync(path.join(DIST_STATIC, 'CNAME'), `${cname}\n`, 'utf8');
  console.log(`[build-static] Wrote dist/static/CNAME (${cname})`);
}

const adsTxtContent = deriveAdsTxtContent();
if (adsTxtContent) {
  fs.writeFileSync(path.join(DIST_STATIC, 'ads.txt'), adsTxtContent, 'utf8');
  console.log('[build-static] Wrote dist/static/ads.txt');
}

// Emit robots.txt and sitemap.xml when canonical origin is known
const rawOrigin = cname
  ? `https://${cname}`
  : (process.env.PAGES_PUBLIC_ORIGIN ?? '').trim().replace(/\/+$/, '');

if (rawOrigin) {
  const siteRoot = `${rawOrigin}${basePath}`;
  const privacyUrl = `${siteRoot}privacy`;
  const sitemapUrl = `${siteRoot}sitemap.xml`;
  const today = new Date().toISOString().slice(0, 10);

  const robotsTxt = `User-agent: *\nAllow: /\nSitemap: ${sitemapUrl}\n`;
  fs.writeFileSync(path.join(DIST_STATIC, 'robots.txt'), robotsTxt, 'utf8');

  const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${siteRoot}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${privacyUrl}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.5</priority>
  </url>
</urlset>
`;
  fs.writeFileSync(path.join(DIST_STATIC, 'sitemap.xml'), sitemapXml, 'utf8');
  console.log(`[build-static] Wrote dist/static/robots.txt and sitemap.xml (${siteRoot})`);
}

console.log(`[build-static] Static build ready in dist/static (base=${basePath})`);
