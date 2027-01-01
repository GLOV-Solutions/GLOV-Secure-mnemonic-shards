# GLOV Secure – Mnemonic Shards

Privacy‑first, offline tool to split a BIP‑39 mnemonic into multiple shards using Shamir’s Secret Sharing (SSS), with recovery from a configurable threshold of shards. Optional shard encryption using OpenPGP (GPG‑compatible). Everything runs client‑side in your browser and works offline via a service worker.

- 12 or 24 words, 3–7 total shards, 2–5 recovery threshold
- Full BIP‑39 mnemonic validation (wordlist + checksum), auto‑complete suggestions, duplicate detection
- Optional AES‑256 encryption via OpenPGP
- Optional BIP-39 passphrase: keep it separately, or split it with the mnemonic in GLOV Secure mode
- Optional per-shard QR / Print export (plain or encrypted QR wrapper)
- Advanced compatibility mode: SLIP-39 share generation/recovery for interoperable wallet workflows
- No network calls; ideal for air‑gapped usage

## User Documentation

- End-user guide (EN): `docs/user-guide.md`
- End-user guide (FR): `docs/guide-utilisateur.md`

## Security Notice

- Prefer an isolated (air‑gapped) environment. No data (words, shards, files) is sent over the network.
- You are responsible for any copied/downloaded shards. Store them in separate, secure locations.
- If you enable encryption, you must remember the password — it is required for recovery.

## Requirements

- Node.js **24.24.0+ within 24.x** (recommended, pinned in `.nvmrc`), or **26.15.1+ within 26.x**. CI and both Docker stages use 24.24.0, which includes the December 2026 security fixes.
- Docker (optional) for containerized deployment

## Quick Start

### Docker (recommended)
```bash
git clone <repository-url>
cd GLOV-Secure-mnemonic-shards
docker-compose up -d --build
# Open http://localhost:8848
```

### Local development
```bash
npm ci
npm run dev
# Open http://localhost:5173
```

With nvm installed, run `nvm install && nvm use` before installing dependencies. Node 20 and older unpatched Node 22/24/26 runtimes are outside the supported project configuration.

### Generation transparency

After generating a mnemonic, the app displays its BIP-39 input size (128 bits / 16 random bytes for 12 words, or 256 bits / 32 random bytes for 24), checksum size, and the source `crypto.getRandomValues()` (browser Web Crypto). Generation runs locally and fails if this cryptographic source is unavailable. The panel remains visible during automatic shard generation and is cleared when the words are edited or replaced.

These are the random input sizes used by the generator, not a statistical measurement of a single phrase or an audit of the browser. Checksum bits and the optional passphrase are excluded. See the [Web Crypto specification](https://www.w3.org/TR/2017/REC-WebCryptoAPI-20170126/#Crypto-method-getRandomValues).

The [October 21, 2026 Node.js advisory](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases) includes CVE-2026-106074: repeated cached `randomUUID()` / `randomInt()` values in Node startup snapshots and single executable applications. The browser mnemonic generator uses `getRandomValues()` and this repository does not create Node startup snapshots or single executable applications. Node is still used for builds, tooling and the Docker static server, so these runtimes must use a patched version. This scope assessment does not establish that every dependency or deployment is free of vulnerabilities.

The [October security review](docs/security-review-2026-10-21.md) describes the dependency tree at the time. From v1.1.3, the SLIP-39 browser build uses Web Crypto for randomness and SHA-256 HMAC/PBKDF2 from @noble/hashes. It no longer bundles crypto-browserify or elliptic.

### Offline use and session cleanup

- For an isolated machine, verify the release checksum and open index.single.html directly. It includes the scripts, styles, logo, background and favicon.
- For HTTPS or localhost, wait for **Ready for offline use** before disconnecting. The service worker checks and caches the application files under the current site path. Clearing site data removes this copy. Keep a verified standalone file with your backup procedure.
- Before displaying shares, the app checks each one in a threshold-sized recovery set and compares the recovered phrase and any included passphrase. Changing the words, passphrase settings, format, count or threshold discards the displayed set and closes its QR windows. Never mix downloaded files from different generations.
- **Clear session** removes the current inputs, imported files, recovery results and shares from the app. It leaves the system clipboard, downloaded files, browser cache and language preference intact. JavaScript cannot guarantee physical memory erasure.

## Production Build

### Standard bundle
```bash
npm run build
```
Outputs to `dist/`. Use `npm run preview` to serve this directory locally.

### Single‑file bundle + hash
```bash
npm run build:single
```
Produces:
- `dist/index.single.html` (CSS/JS inlined for fully offline/embedded use)
- `dist/VERSION.txt` (SHA‑256 of the bundle)
- `dist/manifest.json` (build metadata + deterministic SHA‑256 inventory of `dist/` files)

### Verify the hash
- macOS/Linux:
```bash
shasum -a 256 dist/index.single.html
```
- Windows PowerShell:
```powershell
Get-FileHash dist/index.single.html -Algorithm SHA256
```

### Verify against manifest
- Compare `dist/index.single.html` SHA‑256 with:
  - `dist/VERSION.txt`, and
  - `dist/manifest.json` entry where `path` is `index.single.html`
- Optional (macOS/Linux with `jq`):
```bash
jq -r '.dist.files[] | select(.path=="index.single.html") | .sha256' dist/manifest.json
```

## Usage

### Generate
- Choose 12 or 24 words.
- Generate or enter the mnemonic phrase (auto‑complete + full BIP‑39 checksum validation).
- Select total shards (3–7) and threshold (2–5).
- Select backup format:
  - `GLOV Secure format` (recommended/default): notarial backup workflow with `.txt`, optional `.gpg`, QR/Print.
  - `SLIP-39 compatible format` (advanced): interoperability with SLIP-39 compatible wallets/tools.
- Optional: enable encryption and set a strong password (AES‑256 via OpenPGP).
- Click “Generate Shares”, then copy/download each shard.
- Optional: click `QR / Print` on a shard to open a printable page with one QR for that shard only.

### Recover
- “Paste” tab: paste one shard per line.
- Paste/recovery accepts:
  - GLOV legacy Base64 payloads
  - `GLOV-SHARD-V1` wrappers
  - `GLOV-SHARD-GPG-V1` wrappers
  - OpenPGP armored shares
  - SLIP-39 share phrases
- Paste/recovery also accepts QR wrappers:
  - `GLOV-SHARD-V1:<base64-share-payload>`
  - `GLOV-SHARD-GPG-V1:<base64url-of-armored-pgp-message>`
- “Files” tab: drag‑and‑drop `.txt` (standard) and/or `.gpg` (encrypted) shards.
- If `.gpg` files are present, enter the decryption password.
- Click “Recover Mnemonic” once the threshold is met.
- Included BIP-39 passphrases can be revealed or copied separately from the words. Separately stored passphrases must still be entered in the original BIP-39 wallet.

### BIP-39 passphrase ("25th word")

Before generating shards, choose the optional passphrase backup mode:

- **No passphrase backup** keeps the existing mnemonic-only format.
- **Keep separately** never asks for or stores the passphrase. GLOV Secure records a recovery reminder inside the split secret. SLIP-39 exports mnemonic entropy only, so its recovery cannot identify whether a BIP-39 passphrase was used.
- **Include in the shards** requires GLOV Secure and matching passphrase/confirmation fields. The words and passphrase are split together; enough shards recover both. The passphrase is never added to the public share metadata or printed outside the split secret.

The passphrase may contain several words. Case, spaces and Unicode text are preserved exactly. BIP-39 wallets apply NFKD normalization when deriving the wallet; the backup does not rewrite the original text. It is distinct from GPG encryption and SLIP-39 passwords. A different passphrase opens a different wallet; this app does not modify an existing wallet or verify which wallet a passphrase opens.

Backups using the new GLOV passphrase modes require this updated app to recover. Keep an offline copy of the matching app alongside your backup procedure. Existing mnemonic-only shards remain recoverable.
- Recovery format detection badge:
  - `Detected format: GLOV Secure shards`
  - `Detected format: GLOV Secure encrypted shards`
  - `Detected format: SLIP-39 compatible shares`
- Mixed-format protection:
  - GLOV and SLIP-39 cannot be mixed in one recovery set.
  - Incompatible SLIP-39 sets cannot be mixed.

### Best practices
- Store shards separately; never keep all shards together.
- If you encrypt, store the password safely — it is required for recovery.
- This tool shards the BIP‑39 mnemonic phrase itself, not the derived BIP‑39 binary seed.

## Share Formats

- Standard (copy/paste or `.txt`):
  - Base64 of a JSON object: `{ setId?, index, threshold, total, data }`
  - New shares include `setId` to ensure all shares in recovery come from the same generated set.
  - `data` contains Base64 of the raw SSS bytes.
- Encrypted (`.gpg`):
  - OpenPGP ASCII armor (works with `gpg --decrypt shard.gpg`).
  - All shards in a set use the same password chosen at generation time.
- SLIP-39 compatible shares:
  - Human-readable SLIP-39 word phrases (one share per phrase).
  - Exported as plain text and available in QR/Print view.
  - `.gpg` export is intentionally disabled for SLIP-39 mode in the current version.
- QR wrappers (for print/scan workflows):
  - Plain shard QR: `GLOV-SHARD-V1:<payload_base64>`
  - Encrypted shard QR (recommended for third-party storage): `GLOV-SHARD-GPG-V1:<base64url(armored PGP)>`
  - One QR must contain one shard only (never multiple shards, never the full mnemonic).

## Tech Stack

- SSS: `shamir-secret-sharing`
- Encryption: `openpgp`
- Build: `Vite`
- Language: JavaScript (ES modules), CSS3
- Offline: service worker (`public/sw.js`), local assets only

## Project Structure (excerpt)

- `index.html` — Main UI, loads `src/main.js`
- `src/components/` — UI logic (MnemonicInput, ShareManager, RecoveryTabManager, PasswordDialog)
- `src/formats/` — Format modules (`glovShard.js`, `slip39Shard.js`, `formatDetector.js`)
- `src/utils/` — Validation, i18n, helpers, encryption, DOM utils
- `src/constants/` — Config, i18n, BIP‑39 list
- `public/` — Service worker, favicon, assets
- `tools/inline-build.mjs` — Inlines CSS/JS for single‑file bundle
- `tools/hash.mjs` — SHA‑256 → `VERSION.txt`
- `tools/manifest.mjs` — Build manifest + SHA‑256 inventory → `manifest.json`
- `Dockerfile`, `docker-compose.yml` — Static deployment (port 8848), non‑root, read‑only FS

## Offline regression tests

Run the following after npm ci. Chromium tests use only test data, a temporary standalone file and a local server. They disconnect after one visit and exercise both root and subdirectory hosting.

    npm test
    npm run build:single
    npx playwright-core install chromium --only-shell
    npm run test:browser

## Deployment

- Docker: non‑root image, healthcheck, read‑only filesystem
- Static hosting: serve `dist/` with any HTTP server
- Single‑file: `dist/index.single.html` for embedded or fully offline environments

## GitHub Release Assets

Workflow: `.github/workflows/release.yml`

Triggers:
- Push a tag matching `v*` (example: `v1.0.4`)
- Manual run via `workflow_dispatch` with `tag_name`

Published release assets:
- `webui-dist.zip` (full `dist/` package)
- `webui-dist.zip.sha256` (SHA‑256 of the zip)
- `dist/index.single.html`
- `dist/VERSION.txt`
- `dist/manifest.json`

## Internationalization

- Languages: EN and FR (switcher in UI)
- Dynamic labels update at runtime

## License

- ISC (see `package.json`)

## Acknowledgements

- shamir-secret-sharing, openpgp, Vite, and the open‑source community
