import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const dist = resolve(process.env.DIST_DIR || 'dist');
const folder = await mkdtemp(join(tmpdir(), 'glov-offline-'));
const standalone = join(folder, 'backup.html');
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png', ico: 'image/x-icon' };
const server = createServer(async (req, res) => {
  const path = req.url.split('?')[0].replace(/^\/(?:(?:subpath|incomplete)\/)?/, '') || 'index.html';
  if (!/^(assets\/)?[\w.-]+$/.test(path)) return res.writeHead(404).end();
  if (req.url === '/incomplete/favicon.ico') return res.writeHead(404).end();
  try {
    const data = await readFile(join(dist, path));
    res.writeHead(200, { 'Content-Type': types[path.split('.').pop()], 'Cache-Control': 'no-store' }).end(data);
  } catch {
    res.writeHead(404).end();
  }
});

const browser = await chromium.launch();
const mnemonic = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const passphrase = '  Été ✨  ';
const password = 'Test-only-Offline!2027';
async function exercise(url, offline) {
  const context = await browser.newContext({ offline });
  const errors = [];
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  context.on('weberror', event => errors.push(event.error().message));
  context.on('request', request => {
    const target = new URL(request.url());
    if (['http:', 'https:'].includes(target.protocol) && (offline || target.hostname !== '127.0.0.1')) {
      errors.push('Unexpected request to ' + target.origin);
    }
  });
  page.on('requestfailed', request => errors.push('Failed request ' + request.url()));
  let legacyShares;
  if (offline && process.env.LEGACY_HTML) {
    const baseline = await context.newPage();
    await baseline.goto(pathToFileURL(process.env.LEGACY_HTML).href);
    await baseline.locator('#word1').waitFor();
    await baseline.locator('#words12').click();
    for (const [index, word] of mnemonic.split(' ').entries()) {
      await baseline.locator(`#word${index + 1}`).fill(word);
    }
    await baseline.selectOption('#threshold', '2');
    await baseline.selectOption('#backupFormat', 'slip39');
    await baseline.locator('#generateBtn').click();
    await baseline.locator('.share-content').first().waitFor();
    legacyShares = await baseline.locator('.share-content').allTextContents();
    await baseline.close();
  }
  await page.goto(url);
  if (offline) {
    await page.locator('#offlineStatus[data-i18n="offlineFile"]').waitFor();
    assert.match(await page.locator('link[rel="icon"]').getAttribute('href'), /^data:image\/x-icon/);
    assert.ok(await page.evaluate(() => getComputedStyle(document.documentElement)
      .getPropertyValue('--glov-background').includes('data:image/png')));
  } else {
    // No second online navigation and no assistance from the browser HTTP cache.
    await page.locator('#offlineStatus[data-i18n="offlineReady"]').waitFor();
    await context.setOffline(true);
    await page.reload();
    await page.locator('#offlineStatus[data-i18n="offlineReady"]').waitFor();
    await page.goto(new URL('index.html?offline', url).href);
    await page.locator('#offlineStatus[data-i18n="offlineReady"]').waitFor();
  }
  assert.ok(await page.locator('.logo-img').evaluate(img => img.naturalWidth > 0));
  await page.locator('#word1').waitFor();
  await page.locator('#generateMnemonicBtn').click();
  await page.waitForFunction(() => document.querySelector('#mnemonicEntropyBits').textContent.includes('256'));
  const generate = async () => {
    await page.locator('#generateBtn').click();
    await page.locator('.share-content').first().waitFor();
  };
  const noShares = async () => {
    assert.equal(await page.locator('.share-item').count(), 0);
    assert.equal(await page.locator('#sharesResult').isVisible(), false);
  };
  await generate();
  await page.locator('#word1').click();
  assert.ok(await page.locator('#sharesResult').isVisible());
  await page.locator('#generateMnemonicBtn').click();
  await noShares();
  await generate();
  await page.selectOption('#threshold', '2');
  await noShares();
  await generate();
  await page.selectOption('#totalShares', '3');
  await noShares();
  await generate();
  await page.locator('#word1').fill('');
  await noShares();
  await page.locator('#words12').click();
  for (const [index, word] of mnemonic.split(' ').entries()) {
    await page.locator(`#word${index + 1}`).fill(word);
  }
  const threshold = Number(await page.locator('#threshold').inputValue());
  const recover = async (shares, encrypted = false) => {
    await page.locator('#recoverInput').fill(shares.slice(0, threshold).join('\n'));
    await page.locator('#recoverBtn').click();
    if (encrypted) {
      await page.locator('#dialogPasswordInput').fill(password);
      await page.locator('#dialogConfirmBtn').click();
    }
    await page.locator('.recovered-mnemonic').waitFor();
    assert.equal((await page.locator('.recovered-mnemonic').textContent()).trim().replace(/\s+/g,' '), mnemonic);
  };
  await page.selectOption('#backupFormat', 'slip39');
  await page.locator('#generateBtn').click();
  await page.locator('.share-content').first().waitFor();
  const slip39 = await page.locator('.share-content').allTextContents();
  await recover(slip39);
  if (legacyShares) await recover(legacyShares);
  console.log('SLIP-39 generation and recovery passed');

  await page.selectOption('#backupFormat', 'glov');
  await noShares();
  await page.selectOption('#bip39PassphraseMode', 'included');
  await page.locator('#bip39Passphrase').fill(passphrase);
  await page.locator('#bip39PassphraseConfirm').fill(passphrase);
  await generate();
  await page.locator('#bip39PassphraseConfirm').fill('changed');
  await noShares();
  await page.locator('#bip39PassphraseConfirm').fill(passphrase);
  await page.locator('#generateBtn').click();
  await page.waitForFunction(() => document.querySelector('.share-content')?.textContent.startsWith('ey'));
  const glov = await page.locator('.share-content').allTextContents();
  await recover(glov);
  assert.equal(await page.locator('.recovered-passphrase-value').textContent(), passphrase);
  console.log('GLOV generation, recovery and exact passphrase round-trip passed');

  const qrPopup = page.waitForEvent('popup');
  await page.locator('.share-item .download-btn').nth(1).click();
  const qr = await qrPopup;
  await qr.locator('img[src^="data:image/png"]').waitFor();
  await page.locator('#btnLangFr').click();
  assert.match(await page.locator('#offlineStatus').textContent(), /hors ligne/);
  assert.equal(await page.locator('#thresholdDisplay').textContent(), String(threshold));
  console.log('QR generation passed');
  await page.locator('label').filter({ has: page.locator('#enableEncryption') }).click();
  assert.equal(await page.locator('#enableEncryption').isChecked(), true);
  await page.locator('#encryptionPassword').fill(password);
  await page.locator('#confirmPassword').fill(password);
  const encrypted = [];
  for (let index = 0; index < threshold; index++) {
    const pending = page.waitForEvent('download');
    await page.locator('.share-item').nth(index).locator('.download-btn').first().click();
    const download = await pending;
    assert.match(download.suggestedFilename(), /\.gpg$/);
    encrypted.push(await readFile(await download.path(), 'utf8'));
  }
  await recover(encrypted, true);
  assert.equal(await page.locator('.recovered-passphrase-value').textContent(), passphrase);
  console.log('GPG export and password-protected recovery passed');
  await page.locator('#uploadTabBtn').click();
  await page.locator('#fileInput').setInputFiles(glov.slice(0, threshold).map((text, i) => ({
    name: 'test-' + i + '.txt', mimeType: 'text/plain', buffer: Buffer.from(text),
  })));
  await page.locator('#recoverBtn').click();
  await page.locator('#uploadRecoverResult .recovered-mnemonic').waitFor();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#clearSession').click();
  await noShares();
  if (!qr.isClosed()) await qr.waitForEvent('close');
  assert.equal(await page.locator('.recovered-mnemonic, .recovered-passphrase-value, #filesList > *').count(), 0);
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('input, textarea')]
    .every(input => input.type === 'checkbox' ? !input.checked : !input.value)));
  await page.locator('label').filter({ has: page.locator('#autoShardAfterMnemonic') }).click();
  await page.locator('#generateMnemonicBtn').click();
  await page.locator('.share-content').first().waitFor();
  await page.selectOption('#bip39PassphraseMode', 'separate');
  await noShares();
  assert.deepEqual(errors, []);
  await context.close();
  console.log('Offline checks passed for ' + url);
}

try {
  await copyFile(join(dist, 'index.single.html'), standalone);
  await exercise(pathToFileURL(standalone).href, true);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const root = 'http://127.0.0.1:' + server.address().port + '/';
  await exercise(root, false);
  await exercise(root + 'subpath/', false);
  const page = await browser.newPage();
  await page.goto(root + 'incomplete/');
  await page.locator('#offlineStatus[data-i18n="offlineUnavailable"]').waitFor({ timeout: 20000 });
  assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), false);
  console.log('Incomplete offline installation correctly reported');
} finally {
  server.close();
  await rm(folder, { recursive: true, force: true });
  await browser.close();
}
