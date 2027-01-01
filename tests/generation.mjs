import assert from 'node:assert/strict';
import slip39Helper from 'slip39/src/slip39_helper.js';
import { mnemonicToSeedSync } from '@scure/bip39';
import { combine } from 'shamir-secret-sharing';
import { PasswordDialog } from '../src/components/PasswordDialog.js';
import { ShareManager } from '../src/components/ShareManager.js';
import { i18n } from '../src/utils/i18n.js';
import { decryptWithPassword, encryptWithPassword } from '../src/utils/encryption.js';
import {
  detectShareCollectionFormat,
  detectShareFormat,
  exportShares,
  verifyGeneratedShares,
  recoverFromShares,
  SHARE_FORMAT,
} from '../src/formats/index.js';
import { validateShareCollection, wrapPlainShareForQr, wrapEncryptedShareForQr } from '../src/utils/validation.js';

const MNEMONIC_12 = `${'abandon '.repeat(11)}about`;
const MNEMONIC_24 = `${'abandon '.repeat(23)}art`;

function combinations(values, size) {
  const result = [];

  function visit(start, current) {
    if (current.length === size) {
      result.push(current.slice());
      return;
    }

    for (let index = start; index <= values.length - (size - current.length); index += 1) {
      current.push(values[index]);
      visit(index + 1, current);
      current.pop();
    }
  }

  visit(0, []);
  return result;
}

function decodeGlovShare(share) {
  return JSON.parse(atob(share));
}

function encodeSlip39TestShare({
  identifier = 12345,
  groupIndex = 0,
  groupThreshold = 2,
  groupCount = 3,
  memberIndex = 0,
  memberThreshold = 1,
  shareByte = 1,
} = {}) {
  return slip39Helper.encodeMnemonic(
    identifier,
    1,
    0,
    groupIndex,
    groupThreshold,
    groupCount,
    memberIndex,
    memberThreshold,
    Array(16).fill(shareByte),
  );
}

function createFakeElement(tagName = 'div') {
  const element = {
    tagName,
    children: [],
    parentNode: null,
    style: {},
    attributes: {},
    listeners: {},
    className: '',
    id: '',
    value: '',
    textContent: '',
    innerHTML: '',
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      this.children = this.children.filter((candidate) => candidate !== child);
      child.parentNode = null;
      return child;
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    addEventListener(name, listener) {
      element.listeners[name] = listener;
    },
    focus() {},
  };

  element.classList = {
    add(...classNames) {
      const classes = new Set(element.className.split(/\s+/).filter(Boolean));
      classNames.forEach((className) => classes.add(className));
      element.className = [...classes].join(' ');
    },
    remove(...classNames) {
      const removed = new Set(classNames);
      element.className = element.className
        .split(/\s+/)
        .filter((className) => className && !removed.has(className))
        .join(' ');
    },
    contains(className) {
      return element.className.split(/\s+/).includes(className);
    },
  };

  return element;
}

function findFakeElement(root, selector) {
  const matches = selector.startsWith('#')
    ? (element) => element.id === selector.slice(1)
    : (element) => element.className.split(/\s+/).includes(selector.slice(1));

  if (matches(root)) return root;
  for (const child of root.children) {
    const match = findFakeElement(child, selector);
    if (match) return match;
  }
  return null;
}

async function testPasswordDialogVisibility() {
  const previousDocument = globalThis.document;
  const body = createFakeElement('body');
  globalThis.document = {
    body,
    createElement: (tagName) => createFakeElement(tagName),
    querySelector: (selector) => findFakeElement(body, selector),
  };

  try {
    const dialog = new PasswordDialog();
    const pendingPassword = dialog.show();
    const overlay = globalThis.document.querySelector('.password-dialog-overlay');
    const passwordInput = globalThis.document.querySelector('#dialogPasswordInput');

    assert.ok(overlay, 'password dialog must be mounted');
    assert.equal(overlay.classList.contains('active'), true, 'password dialog must be visible');
    assert.equal(passwordInput?.type, 'password', 'password input must be available');

    dialog.handleCancel();
    await assert.rejects(pendingPassword, /cancelled password input/i);
  } finally {
    if (previousDocument === undefined) {
      delete globalThis.document;
    } else {
      globalThis.document = previousDocument;
    }
  }
}

async function recoverThroughShareManager(shares, pasted, password = '') {
  const previousDocument = globalThis.document;
  const recoverInput = { value: shares.join('\n') };
  const recoverResult = {};
  const recoverButton = { disabled: false, textContent: '' };
  const elements = new Map([
    ['#recoverInput', recoverInput],
    ['#recoverResult', recoverResult],
    ['#recoverBtn', recoverButton],
  ]);
  globalThis.document = {
    querySelector: (selector) => elements.get(selector) || null,
  };

  try {
    const manager = new ShareManager();
    let displayedResult = null;
    let recoveryError = null;
    manager.displayRecoverResult = (mnemonic, usedShares, threshold, backup) => {
      displayedResult = { mnemonic, usedShares, threshold, backup };
    };
    manager.displayRecoveryFailure = (error) => {
      recoveryError = error;
    };
    manager.showInfo = () => {};
    if (password) {
      manager.getPasswordFromDialog = async () => password;
    }

    const success = pasted
      ? await manager.recoverMnemonic()
      : await manager.recoverMnemonicWithShares(shares);

    assert.equal(success, true, recoveryError?.message || 'ShareManager recovery failed');
    return displayedResult;
  } finally {
    if (previousDocument === undefined) {
      delete globalThis.document;
    } else {
      globalThis.document = previousDocument;
    }
  }
}

async function withSecureContext(fn) {
  const previousWindow = globalThis.window;
  globalThis.window = { isSecureContext: true };

  try {
    await fn();
  } finally {
    if (previousWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = previousWindow;
    }
  }
}

async function testGlovGeneration() {
  const total = 5;
  const threshold = 3;
  const generated = await exportShares({
    mnemonic: MNEMONIC_24,
    total,
    threshold,
    format: SHARE_FORMAT.GLOV_SECURE,
  });

  assert.equal(generated.format, SHARE_FORMAT.GLOV_SECURE);
  assert.equal(generated.total, total);
  assert.equal(generated.threshold, threshold);
  assert.equal(generated.shares.length, total);
  assert.equal(new Set(generated.shares).size, total, 'GLOV shares must be unique');
  assert.ok(generated.setId, 'GLOV generation must return a set identifier');

  const payloads = generated.shares.map(decodeGlovShare);
  assert.deepEqual(payloads.map(({ index }) => index), [1, 2, 3, 4, 5]);
  assert.ok(payloads.every(({ setId }) => setId === generated.setId));
  assert.ok(payloads.every((payload) => payload.threshold === threshold && payload.total === total));
  assert.ok(payloads.every(({ data }) => atob(data).length > 0));
  assert.ok(generated.shares.every(
    (share) => detectShareFormat(share).format === SHARE_FORMAT.GLOV_SECURE,
  ));

  const validation = validateShareCollection(generated.shares);
  assert.equal(validation.isValid, true, validation.errors.join(' | '));

  for (const subset of combinations(generated.shares, threshold)) {
    const recovered = await recoverFromShares({
      shares: subset,
      format: SHARE_FORMAT.GLOV_SECURE,
      password: '',
    });
    assert.equal(recovered.mnemonic, MNEMONIC_24, 'every threshold-sized GLOV subset must recover');
  }

  await assert.rejects(
    recoverFromShares({
      shares: generated.shares.slice(0, threshold - 1),
      format: SHARE_FORMAT.GLOV_SECURE,
      password: '',
    }),
    /at least 3 shares are required/i,
  );

  const secondGeneration = await exportShares({
    mnemonic: MNEMONIC_24,
    total,
    threshold,
    format: SHARE_FORMAT.GLOV_SECURE,
  });
  assert.notEqual(secondGeneration.setId, generated.setId, 'each GLOV generation needs a new set id');
}

async function testSlip39Generation() {
  const total = 5;
  const threshold = 3;
  const generated = await exportShares({
    mnemonic: MNEMONIC_12,
    total,
    threshold,
    format: SHARE_FORMAT.SLIP39,
  });

  assert.equal(generated.format, SHARE_FORMAT.SLIP39);
  assert.equal(generated.total, total);
  assert.equal(generated.threshold, threshold);
  assert.equal(generated.shares.length, total);
  assert.equal(new Set(generated.shares).size, total, 'SLIP-39 shares must be unique');
  assert.ok(generated.shares.every((share) => share === share.trim().toLowerCase()));
  assert.ok(generated.shares.every((share) => share.split(/\s+/).length >= 20));
  assert.ok(generated.shares.every(
    (share) => detectShareFormat(share).format === SHARE_FORMAT.SLIP39,
  ));
  const generatedSummary = detectShareCollectionFormat(generated.shares);
  assert.equal(generatedSummary.hasIncompatibleSlip39Sets, false);
  assert.equal(generatedSummary.slip39Fingerprints.length, 1);

  for (const subset of combinations(generated.shares, threshold)) {
    const recovered = await recoverFromShares({
      shares: subset,
      format: SHARE_FORMAT.SLIP39,
      password: '',
    });
    assert.equal(recovered.mnemonic, MNEMONIC_12, 'every threshold-sized SLIP-39 subset must recover');
  }

  await assert.rejects(
    recoverFromShares({
      shares: generated.shares.slice(0, threshold - 1),
      format: SHARE_FORMAT.SLIP39,
      password: '',
    }),
  );

  await assert.rejects(
    exportShares({
      mnemonic: `${'abandon '.repeat(11)}abandon`,
      total,
      threshold,
      format: SHARE_FORMAT.SLIP39,
    }),
    /invalid bip-39 mnemonic checksum/i,
  );

}

async function testGlovEncryption() {
  const total = 5;
  const threshold = 3;
  const password = 'Strong#Generation42';
  const generated = await exportShares({
    mnemonic: MNEMONIC_24,
    total,
    threshold,
    format: SHARE_FORMAT.GLOV_SECURE,
  });

  await withSecureContext(async () => {
    const plainShares = generated.shares.slice(0, threshold);
    const encryptedShares = [];

    for (const share of plainShares) {
      encryptedShares.push(await encryptWithPassword(share, password));
    }

    assert.equal(new Set(encryptedShares).size, threshold, 'encrypted shares must be unique');
    assert.ok(encryptedShares.every((share) => share.startsWith('-----BEGIN PGP MESSAGE-----')));
    assert.ok(encryptedShares.every(
      (share) => detectShareFormat(share).format === SHARE_FORMAT.GLOV_SECURE_ENCRYPTED,
    ));
    assert.ok(encryptedShares.every((share, index) => !share.includes(plainShares[index])));

    await assert.rejects(
      decryptWithPassword(encryptedShares[0], 'Wrong#Password42'),
      /invalid password|unable to decrypt/i,
    );

    const decryptedShares = [];
    for (const encryptedShare of encryptedShares) {
      decryptedShares.push(await decryptWithPassword(encryptedShare, password));
    }
    assert.deepEqual(decryptedShares, plainShares);

    const recovered = await recoverFromShares({
      shares: decryptedShares,
      format: SHARE_FORMAT.GLOV_SECURE,
      password: '',
    });
    assert.equal(recovered.mnemonic, MNEMONIC_24, 'encrypted GLOV shares must recover after decryption');
    assert.equal(recovered.bip39Passphrase, undefined, 'legacy GPG backups must remain mnemonic-only');

    await assert.rejects(
      recoverFromShares({
        shares: [plainShares[0], encryptedShares[1]],
        format: '',
        password: '',
      }),
      /do not mix plain shares and GPG shares/i,
    );
  });
}

async function testFormatMixRejection() {
  const glov = await exportShares({
    mnemonic: MNEMONIC_12,
    total: 3,
    threshold: 2,
    format: SHARE_FORMAT.GLOV_SECURE,
  });
  const slip39 = await exportShares({
    mnemonic: MNEMONIC_12,
    total: 3,
    threshold: 2,
    format: SHARE_FORMAT.SLIP39,
  });

  await assert.rejects(
    recoverFromShares({
      shares: [glov.shares[0], slip39.shares[0]],
      format: '',
      password: '',
    }),
    /cannot mix glov secure shards and slip-39 shares/i,
  );
}

async function assertEquivalentRecoveryPaths({ mnemonic, format, ...passphraseOptions }) {
  const generated = await exportShares({
    mnemonic,
    total: 5,
    threshold: 3,
    format,
    ...passphraseOptions,
  });
  const selectedShares = generated.shares.slice(0, 3);

  const pastedRecovery = await recoverFromShares({
    shares: [selectedShares.join('\n')],
    password: '',
  });
  const importedRecovery = await recoverFromShares({
    shares: selectedShares,
    password: '',
  });

  assert.equal(pastedRecovery.mnemonic, mnemonic);
  if (passphraseOptions.bip39PassphraseMode === 'included') {
    assert.equal(pastedRecovery.bip39Passphrase, passphraseOptions.bip39Passphrase);
  }
  assert.deepEqual(
    pastedRecovery,
    importedRecovery,
    `${format} recovery must behave identically for pasted and imported shares`,
  );

  const pastedUiResult = await recoverThroughShareManager(selectedShares, true);
  const importedUiResult = await recoverThroughShareManager(selectedShares, false);
  assert.deepEqual(
    pastedUiResult,
    importedUiResult,
    `${format} ShareManager paths must display the same recovery result`,
  );
  assert.deepEqual(pastedUiResult.backup, pastedRecovery, 'UI must receive all recovered passphrase data');
}

async function testRecoveryInputPaths() {
  await assertEquivalentRecoveryPaths({
    mnemonic: MNEMONIC_24,
    format: SHARE_FORMAT.GLOV_SECURE,
  });
  await assertEquivalentRecoveryPaths({
    mnemonic: MNEMONIC_12,
    format: SHARE_FORMAT.SLIP39,
  });
}

async function testEncryptedRecoveryInputPaths() {
  await withSecureContext(async () => {
    const password = 'correct horse battery staple';
    const generated = await exportShares({
      mnemonic: MNEMONIC_24,
      total: 5,
      threshold: 3,
      format: SHARE_FORMAT.GLOV_SECURE,
      bip39PassphraseMode: 'included',
      bip39Passphrase: 'My separate BIP39 wallet secret',
    });
    const encryptedShares = await Promise.all(
      generated.shares.slice(0, 3).map((share) => encryptWithPassword(share, password)),
    );

    const pastedResult = await recoverThroughShareManager(encryptedShares, true, password);
    const importedResult = await recoverThroughShareManager(encryptedShares, false, password);

    assert.equal(pastedResult.mnemonic, MNEMONIC_24);
    assert.equal(pastedResult.backup.bip39Passphrase, 'My separate BIP39 wallet secret');
    const qrResult = await recoverThroughShareManager(encryptedShares.map(wrapEncryptedShareForQr), true, password);
    assert.deepEqual(qrResult, pastedResult, 'encrypted QR wrappers must retain the BIP-39 passphrase');
    assert.deepEqual(
      pastedResult,
      importedResult,
      'encrypted GLOV recovery must behave identically for pasted and imported shares',
    );
  });
}

async function testRecoveredMnemonicValidation() {
  const generated = await exportShares({
    mnemonic: 'not a valid mnemonic',
    total: 3,
    threshold: 2,
    format: SHARE_FORMAT.GLOV_SECURE,
  });

  await assert.rejects(
    recoverFromShares({
      shares: generated.shares.slice(0, 2),
      password: '',
    }),
    (error) => error.code === 'INVALID_RECOVERED_MNEMONIC',
  );
}

function testSlip39MetadataCompatibility() {
  const firstGroup = encodeSlip39TestShare({
    groupIndex: 0,
    memberIndex: 0,
    memberThreshold: 2,
  });
  const secondGroup = encodeSlip39TestShare({
    groupIndex: 1,
    memberIndex: 0,
    memberThreshold: 3,
    shareByte: 2,
  });

  const compatible = detectShareCollectionFormat([firstGroup, secondGroup]);
  assert.equal(compatible.hasIncompatibleSlip39Sets, false);
  assert.equal(compatible.slip39Fingerprints.length, 1);

  const differentGroupPolicy = encodeSlip39TestShare({
    groupIndex: 1,
    groupThreshold: 3,
    groupCount: 3,
    shareByte: 3,
  });
  assert.deepEqual(
    firstGroup.split(' ').slice(0, 2),
    differentGroupPolicy.split(' ').slice(0, 2),
    'the regression fixture must share the same first two words',
  );

  const incompatiblePolicy = detectShareCollectionFormat([firstGroup, differentGroupPolicy]);
  assert.equal(
    incompatiblePolicy.hasIncompatibleSlip39Sets,
    true,
    'same identifier with different group settings must be rejected',
  );
  assert.equal(incompatiblePolicy.slip39Fingerprints.length, 2);

  const inconsistentMemberThreshold = encodeSlip39TestShare({
    groupIndex: 0,
    memberIndex: 1,
    memberThreshold: 3,
    shareByte: 4,
  });
  const incompatibleGroup = detectShareCollectionFormat([
    firstGroup,
    inconsistentMemberThreshold,
  ]);
  assert.equal(
    incompatibleGroup.hasIncompatibleSlip39Sets,
    true,
    'member thresholds must be consistent inside a group',
  );
}

async function testBip39PassphraseBackups() {
  // Includes leading/trailing spaces, decomposed Unicode, mixed case and HTML-like text.
  const passphrase = '  Café e\u0301 日本語 <img src=x onerror=alert(1)> & "Wallet"  ';
  for (const mnemonic of [MNEMONIC_12, MNEMONIC_24]) {
    for (const mode of ['none', 'separate', 'included']) {
      const generated = await exportShares({
        mnemonic, total: 3, threshold: 2, format: SHARE_FORMAT.GLOV_SECURE,
        bip39PassphraseMode: mode,
        bip39Passphrase: mode === 'included' ? passphrase : '',
      });
      for (const subset of combinations(generated.shares, 2)) {
        const recovered = await recoverFromShares({ shares: subset });
        assert.equal(recovered.mnemonic, mnemonic);
        assert.equal(recovered.bip39PassphraseMode, mode === 'none' ? 'unknown' : mode);
        assert.equal(recovered.bip39Passphrase, mode === 'included' ? passphrase : undefined);
        if (mode === 'included') {
          assert.deepEqual(
            mnemonicToSeedSync(recovered.mnemonic, recovered.bip39Passphrase),
            mnemonicToSeedSync(mnemonic, passphrase),
            'backup must recover the same wallet seed, including passphrase whitespace and Unicode',
          );
          assert.notDeepEqual(
            mnemonicToSeedSync(recovered.mnemonic, recovered.bip39Passphrase),
            mnemonicToSeedSync(mnemonic, ''),
          );
        }
      }
      const rawShares = generated.shares.slice(0, 2).map((share) =>
        Uint8Array.from(atob(decodeGlovShare(share).data), (char) => char.charCodeAt(0)));
      const secret = new TextDecoder().decode(await combine(rawShares));
      if (mode === 'none') {
        assert.equal(secret, mnemonic, 'mnemonic-only exports must retain the legacy payload');
      } else {
        const backup = JSON.parse(secret);
        assert.equal('bip39Passphrase' in backup, mode === 'included');
      }
      for (const share of generated.shares) {
        assert.deepEqual(Object.keys(decodeGlovShare(share)).sort(), ['data', 'index', 'setId', 'threshold', 'total']);
      }
      const qrRecovered = await recoverFromShares({
        shares: generated.shares.slice(0, 2).map(wrapPlainShareForQr),
      });
      assert.equal(qrRecovered.bip39Passphrase, mode === 'included' ? passphrase : undefined);
      await assert.rejects(recoverFromShares({ shares: generated.shares.slice(0, 1) }), /at least 2 shares/i);
    }
  }
  for (const mode of ['separate', 'included']) {
    await assertEquivalentRecoveryPaths({
      mnemonic: MNEMONIC_24, format: SHARE_FORMAT.GLOV_SECURE,
      bip39PassphraseMode: mode,
      bip39Passphrase: mode === 'included' ? passphrase : '',
    });
  }
  await assert.rejects(exportShares({
    mnemonic: MNEMONIC_12, total: 3, threshold: 2, format: SHARE_FORMAT.SLIP39,
    bip39PassphraseMode: 'included', bip39Passphrase: passphrase,
  }), /requires the GLOV Secure format/i);
  const slip39 = await exportShares({
    mnemonic: MNEMONIC_12, total: 3, threshold: 2, format: SHARE_FORMAT.SLIP39,
    bip39PassphraseMode: 'separate',
  });
  const slip39Recovered = await recoverFromShares({ shares: slip39.shares.slice(0, 2) });
  assert.equal(slip39Recovered.mnemonic, MNEMONIC_12);
  assert.equal(slip39Recovered.bip39PassphraseMode, 'unknown');

  for (const options of [
    { bip39PassphraseMode: 'included' },
    { bip39PassphraseMode: 'included', bip39Passphrase: null },
    { bip39PassphraseMode: 'separate', bip39Passphrase: passphrase },
    { bip39PassphraseMode: 'none', bip39Passphrase: passphrase },
    { bip39PassphraseMode: 'invalid' },
  ]) {
    await assert.rejects(exportShares({ mnemonic: MNEMONIC_12, total: 3, threshold: 2, ...options }));
  }
}

async function testInvalidBip39BackupPayloads() {
  const validBackup = {
    type: 'glov-bip39-backup', version: 1, mnemonic: MNEMONIC_12,
    bip39PassphraseMode: 'included', bip39Passphrase: 'wallet passphrase',
  };
  for (const payload of [
    { ...validBackup, version: 2 },
    { ...validBackup, type: 'unknown' },
    { ...validBackup, bip39Passphrase: '' },
    { ...validBackup, bip39Passphrase: 42 },
    { ...validBackup, bip39PassphraseMode: 'separate' },
    { ...validBackup, bip39PassphraseMode: 'unknown' },
    { ...validBackup, mnemonic: null },
  ]) {
    // Construct real shares containing an unsupported secret envelope.
    const generated = await exportShares({ mnemonic: JSON.stringify(payload), total: 3, threshold: 2 });
    await assert.rejects(
      recoverFromShares({ shares: generated.shares.slice(0, 2) }),
      (error) => error.code === 'INVALID_BIP39_BACKUP',
    );
  }
  const invalidMnemonic = await exportShares({
    mnemonic: `${'abandon '.repeat(11)}abandon`, total: 3, threshold: 2,
    bip39PassphraseMode: 'included', bip39Passphrase: 'wallet passphrase',
  });
  await assert.rejects(
    recoverFromShares({ shares: invalidMnemonic.shares.slice(0, 2) }),
    (error) => error.code === 'INVALID_RECOVERED_MNEMONIC_CHECKSUM',
  );
}

async function testBip39PassphraseUI() {
  const previousDocument = globalThis.document;
  const body = createFakeElement('body');
  for (const id of [
    'bip39PassphraseMode', 'bip39PassphraseFields', 'bip39Passphrase', 'bip39PassphraseConfirm',
    'bip39PassphraseIncludedOption', 'bip39PassphraseSeparateHint', 'bip39PassphraseFormatHint',
    'recoverResult',
  ]) {
    const element = createFakeElement('div');
    element.id = id;
    body.appendChild(element);
  }
  globalThis.document = {
    createElement: (tagName) => createFakeElement(tagName),
    querySelector: (selector) => findFakeElement(body, selector),
  };
  try {
    const get = (id) => globalThis.document.querySelector(`#${id}`);
    const mode = get('bip39PassphraseMode');
    const input = get('bip39Passphrase');
    const confirm = get('bip39PassphraseConfirm');
    const manager = new ShareManager();
    let errorMessage = '';
    manager.showError = (message) => { errorMessage = message; };
    manager.showSuccess = () => {};
    manager.displayShares = () => {};
    mode.value = 'included';
    manager.initBip39PassphraseListeners();
    assert.equal(get('bip39PassphraseFields').style.display, '');
    assert.equal(await manager.generateShares(MNEMONIC_12.split(' '), 3, 2), false);
    assert.match(errorMessage, /passphrase/i);
    input.value = '  e\u0301 <script>日本語</script>  ';
    confirm.value = input.value.trim();
    assert.equal(await manager.generateShares(MNEMONIC_12.split(' '), 3, 2), false);
    confirm.value = input.value;
    assert.equal(await manager.generateShares(MNEMONIC_12.split(' '), 3, 2), true);
    const recovered = await recoverFromShares({ shares: manager.currentShares.slice(0, 2) });
    assert.equal(recovered.bip39Passphrase, input.value);
    const expected = {
      mnemonic: MNEMONIC_12, threshold: 2, total: 3, format: SHARE_FORMAT.GLOV_SECURE,
      bip39PassphraseMode: 'included', bip39Passphrase: input.value,
    };
    assert.equal(await verifyGeneratedShares(manager.currentShares, expected), true);
    assert.equal(await verifyGeneratedShares(manager.currentShares, {
      ...expected, bip39Passphrase: input.value.trim(),
    }), false);
    const otherSet = await exportShares(expected);
    await assert.rejects(verifyGeneratedShares([...manager.currentShares.slice(0, 2), otherSet.shares[2]], expected));

    const exportedFiles = manager.currentShares.slice(0, 2).map((share, index) =>
      manager.formatShareFileContent({ index: index + 1, content: share, timestamp: 'test' }));
    const fromFiles = await recoverFromShares({ shares: exportedFiles });
    assert.equal(fromFiles.bip39Passphrase, recovered.bip39Passphrase);

    manager.setBackupFormat(SHARE_FORMAT.SLIP39);
    assert.equal(get('bip39PassphraseIncludedOption').disabled, true);
    assert.deepEqual(manager.currentShares, []);
    assert.equal(await manager.generateShares(MNEMONIC_12.split(' '), 3, 2, SHARE_FORMAT.SLIP39), false);
    assert.deepEqual(manager.currentShares, []);

    mode.value = 'separate';
    mode.listeners.change();
    assert.equal(input.value, '', 'separate mode must clear the entered passphrase');
    assert.equal(confirm.value, '');
    assert.equal(get('bip39PassphraseFields').style.display, 'none');
    manager.setBackupFormat(SHARE_FORMAT.GLOV_SECURE);
    assert.equal(await manager.generateShares(MNEMONIC_12.split(' '), 3, 2), true);
    const separate = await recoverFromShares({ shares: manager.currentShares.slice(0, 2) });
    assert.equal(separate.bip39Passphrase, undefined);
    assert.equal(separate.bip39PassphraseMode, 'separate');

    const pending = manager.generateShares(MNEMONIC_12.split(' '), 3, 2);
    manager.invalidateShares();
    assert.equal(await pending, false);
    assert.deepEqual(manager.currentShares, []);
    manager.displayRecoverResult(recovered.mnemonic, 2, 2, recovered);
    const value = findFakeElement(body, '.recovered-passphrase-value');
    assert.equal(value.textContent, recovered.bip39Passphrase);
    assert.equal(value.innerHTML, '', 'passphrase must be set as text, never interpreted as HTML');
    assert.equal(value.style.display, 'none');
    const reveal = findFakeElement(body, '.download-btn');
    reveal.listeners.click();
    assert.equal(value.style.display, '');
    assert.equal(reveal.attributes['aria-expanded'], 'true');
    reveal.listeners.click();
    assert.equal(value.style.display, 'none');
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
}

async function testGeneratedMnemonicEntropyUI() {
  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  const previousLanguage = i18n.currentLanguage;
  const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const elements = new Map();
  for (const id of ['wordsGrid', 'generateMnemonicBtn', 'autoShardAfterMnemonic', 'mnemonicEntropy', 'mnemonicEntropyBits', 'mnemonicEntropyDetails']) {
    elements.set(`#${id}`, createFakeElement());
  }
  globalThis.document = {
    querySelector: (selector) => elements.get(selector) || null,
    addEventListener() {},
  };
  globalThis.window = { addEventListener() {} };
  try {
    await import('../src/main.js');
    const app = Object.create(globalThis.window.MnemonicSplitApp.prototype);
    let words = [];
    let shardGenerations = 0;
    let generationError = null;
    app.currentWordCount = 12;
    app.generatedMnemonic = null;
    app.mnemonicInput = {
      getWords: () => words,
      setWords(next) { words = next.slice(); return true; },
      setWordCount() {},
    };
    app.shareManager = {
      showSuccess() {},
      showError(message) { generationError = message; },
      hideAllAlerts() {},
      invalidateShares() {},
    };
    app.updateWordCountButtons = () => {};
    app.handleGenerateShares = async () => { shardGenerations++; };
    app.setupEventListeners();
    const panel = elements.get('#mnemonicEntropy');
    const bits = elements.get('#mnemonicEntropyBits');
    const details = elements.get('#mnemonicEntropyDetails');
    const grid = elements.get('#wordsGrid');
    i18n.currentLanguage = 'en';
    app.updateMnemonicGenerationUI();
    assert.equal(panel.style.display, 'none', 'manual input must not claim generated entropy');
    await app.handleGenerateMnemonic();
    assert.equal(panel.style.display, '');
    assert.equal(bits.textContent, '128 bits');
    assert.match(details.textContent, /16 random bytes.*12 words.*4 checksum bits/);
    assert.equal(panel.style.display, '', 'focusing an unchanged phrase must preserve its generation info');
    i18n.currentLanguage = 'fr';
    app.updateMnemonicGenerationUI();
    assert.match(details.textContent, /16 octets aléatoires.*12 mots.*4 bits de contrôle/);

    for (const event of ['input', 'paste', 'mnemonic-selection']) {
      words[0] = words[0] === 'abandon' ? 'ability' : 'abandon';
      grid.listeners[event]();
      assert.equal(panel.style.display, 'none', `${event} edits must clear generation provenance`);
      assert.equal(app.generatedMnemonic, null);
      await app.handleGenerateMnemonic();
    }
    app.setWordCount(24);
    assert.equal(panel.style.display, 'none', 'changing word count must clear the old entropy');
    elements.get('#autoShardAfterMnemonic').checked = true;
    await app.handleGenerateMnemonic();
    assert.equal(shardGenerations, 1);
    assert.equal(panel.style.display, '', 'automatic shards must not replace the entropy display');
    assert.equal(bits.textContent, '256 bits');
    assert.match(details.textContent, /32 octets aléatoires.*24 mots.*8 bits de contrôle/);

    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {} });
    await app.handleGenerateMnemonic();
    assert.ok(generationError, 'unavailable secure randomness must report generation failure');
    assert.equal(panel.style.display, 'none', 'failed generation must not show old entropy');
  } finally {
    i18n.currentLanguage = previousLanguage;
    if (cryptoDescriptor) Object.defineProperty(globalThis, 'crypto', cryptoDescriptor);
    else delete globalThis.crypto;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
}

async function run() {
  await testPasswordDialogVisibility();
  await testGlovGeneration();
  await testSlip39Generation();
  await testGlovEncryption();
  await testFormatMixRejection();
  await testRecoveryInputPaths();
  await testEncryptedRecoveryInputPaths();
  await testRecoveredMnemonicValidation();
  await testBip39PassphraseBackups();
  await testInvalidBip39BackupPayloads();
  await testBip39PassphraseUI();
  await testGeneratedMnemonicEntropyUI();
  testSlip39MetadataCompatibility();
  console.log('generation: all tests passed');
}

run();
