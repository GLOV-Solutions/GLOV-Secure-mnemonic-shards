// vite.config.js
import { defineConfig } from 'vite';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const appVersion = pkg.version || '0.0.0';
const slip39Crypto = fileURLToPath(new URL('./src/utils/slip39-browser-crypto.js', import.meta.url));
const slip39Helper = /[\\/]node_modules[\\/]slip39[\\/]src[\\/]slip39_helper\.js$/;

// Keep the helper in CommonJS so Vite can process its existing exports.
function withSlip39Buffer(source) {
  return "const { Buffer } = require('buffer/');\n" + source;
}

export default defineConfig(({ mode }) => ({
  // Relative asset paths: works on root domains, sub-path hosting, and offline/static folders.
  base: './',
  resolve: {
    alias: [{ find: /^crypto$/, replacement: slip39Crypto }],
  },
  // slip39's CommonJS helper uses Buffer without declaring it.
  plugins: [{
    name: 'offline-assets',
    apply: 'build',
    writeBundle({ dir }, bundle) {
      // Only public application assets go into the cache. Never cache user input.
      const paths = [...Object.keys(bundle), 'favicon.ico', 'assets/glovfond-secure.png', 'assets/glov-secure-logo.svg'].sort();
      const files = Object.fromEntries(paths.map(path => [
        path, 'sha256-' + createHash('sha256').update(readFileSync(join(dir, path))).digest('base64'),
      ]));
      const template = readFileSync(new URL('./public/sw.js', import.meta.url), 'utf8');
      const hash = createHash('sha256').update(template).update(JSON.stringify(files)).digest('hex');
      writeFileSync(join(dir, 'sw.js'), template
        .replace('__GLOV_VERSION__', appVersion)
        .replace('__GLOV_HASH__', hash)
        .replace('/* GLOV_FILES */ {}', JSON.stringify(files)));
    },
  }, {
    name: 'slip39-browser-buffer',
    apply: 'build',
    enforce: 'pre',
    transform(source, id) {
      if (slip39Helper.test(id)) {
        return { code: withSlip39Buffer(source), map: null };
      }
    },
  }],
  optimizeDeps: {
    esbuildOptions: {
      plugins: [{
        name: 'slip39-browser-buffer',
        setup(build) {
          build.onLoad({ filter: slip39Helper }, ({ path }) => ({
            contents: withSlip39Buffer(readFileSync(path, 'utf8')),
          }));
        },
      }],
    },
  },
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  build: {
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
    cssCodeSplit: true,
    rollupOptions: { output: { manualChunks: undefined } },
    minify: mode === 'production' ? 'terser' : 'esbuild',
    terserOptions: {
      compress: {
        drop_console: true,
        drop_debugger: true,
        passes: 2
      },
      format: { comments: false }
    }
  }
}));
