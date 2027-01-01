// Inline built CSS/JS into dist/index.html and output dist/index.single.html
// Uses html-minifier-terser (or html-minifier) if available to minify HTML/CSS.
// Keeps it dependency-light with graceful fallback minification.

import { promises as fs } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const distDir = resolve(__dirname, '..', 'dist');
const inputHtmlPath = resolve(distDir, 'index.html');
const outputHtmlPath = resolve(distDir, 'index.single.html');

// Try to load html-minifier-terser first, then html-minifier; fallback to no-op.
async function loadMinifier() {
  const options = {
    collapseWhitespace: true,
    removeComments: true,
    removeRedundantAttributes: true,
    removeScriptTypeAttributes: true,
    removeStyleLinkTypeAttributes: true,
    useShortDoctype: true,
    minifyCSS: true,
    // Vite already minifies the JS bundle. Re-minifying a huge inline module
    // increases the chance of parser regressions for no practical gain.
    minifyJS: false,
    keepClosingSlash: true,
  };

  try {
    const m = await import('html-minifier-terser');
    return async (html) => await m.minify(html, options);
  } catch {}
  try {
    const m = await import('html-minifier');
    return (html) => m.minify(html, options);
  } catch {}
  return (html) => html;
}

function isExternalPath(p) {
  return /^https?:\/\//i.test(p) || /^\/\//.test(p);
}

function escapeInlineScript(js) {
  // Prevent accidental script termination and legacy HTML parser edge cases.
  return js
    .replace(/<\/script/gi, '<\\/script')
    .replace(/<!--/g, '<\\!--');
}

function toFsPath(href) {
  // Resolve href to a file under dist (strip leading '/')
  const cleaned = href.startsWith('/') ? href.slice(1) : href;
  return resolve(distDir, cleaned);
}

async function dataUrl(path, type) {
  const bytes = await fs.readFile(toFsPath(path));
  return 'data:' + type + ';base64,' + bytes.toString('base64');
}

function replaceLiteral(source, search, replacement) {
  // Replacement strings expand $&, $`, and $'. Use a callback so bundled
  // assets are inserted byte-for-byte.
  return source.replace(search, () => replacement);
}

async function inlineAssets(html) {
  let result = html.replace('<html ', '<html data-standalone ');

  const icon = await dataUrl('favicon.ico', 'image/x-icon');
  result = result.replace(/(<link\s+[^>]*rel="icon"[^>]*href=")[^"]+"/i, '$1' + icon + '"');

  // Both theme rules use the same background. Store its bytes only once.
  const background = await dataUrl('assets/glovfond-secure.png', 'image/png');
  const linkRe = /<link\s+[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi;
  for (const [fullTag, href] of result.matchAll(linkRe)) {
    if (isExternalPath(href)) throw new Error('External stylesheet in offline build');
    const source = await fs.readFile(toFsPath(href), 'utf8');
    const css = source.replace(/url\(["']?[^)]*glovfond-secure\.png["']?\)/g, 'var(--glov-background)');
    if (/url\((?!["']?data:)/i.test(css)) throw new Error('Unresolved offline CSS asset');
    result = replaceLiteral(result, fullTag, '<style>:root{--glov-background:url(' + background + ')}' + css + '</style>');
  }

  // Inline <script ... src="..."></script>
  const scriptRe = /<script\s+([^>]*?)src=["']([^"']+)["']([^>]*)><\/script>/gi;
  const scriptMatches = [...result.matchAll(scriptRe)];
  for (const m of scriptMatches) {
    const fullTag = m[0];
    const preAttrs = m[1] || '';
    const src = m[2];
    const postAttrs = m[3] || '';
    if (isExternalPath(src)) throw new Error('External script in offline build');
    const jsPath = toFsPath(src);
    const mergedAttrs = `${preAttrs} ${postAttrs}`;
    const attrs = mergedAttrs
      .replace(/\bsrc=["'][^"']+["']/i, '')
      .trim();
    const attrString = attrs ? ` ${attrs}` : '';
    const js = await fs.readFile(jsPath, 'utf8');
    const safeJs = escapeInlineScript(js);
    result = replaceLiteral(result, fullTag, '<script' + attrString + '>' + safeJs + '</script>');
  }

  // Inline local SVG images used by the HTML shell.
  const svgImgRe = /<img\s+([^>]*?)src=["']([^"']+\.svg)["']([^>]*)>/gi;
  const svgImgMatches = [...result.matchAll(svgImgRe)];
  for (const m of svgImgMatches) {
    const fullTag = m[0];
    const preAttrs = m[1] || '';
    const src = m[2];
    const postAttrs = m[3] || '';
    if (isExternalPath(src)) throw new Error('External image in offline build');
    const svg = await dataUrl(src, 'image/svg+xml');
    result = replaceLiteral(result, fullTag, '<img ' + preAttrs + 'src="' + svg + '"' + postAttrs + '>');
  }

  return result;
}

try {
  const minify = await loadMinifier();
  const html = await fs.readFile(inputHtmlPath, 'utf8');
  const inlined = await inlineAssets(html);
  const minified = await minify(inlined);
  await fs.writeFile(outputHtmlPath, minified, 'utf8');
  // eslint-disable-next-line no-console
  console.log(`[inline-build] Wrote ${outputHtmlPath}`);
} catch (err) {
  console.error('[inline-build] Failed:', err.message || err);
  process.exit(1);
}
