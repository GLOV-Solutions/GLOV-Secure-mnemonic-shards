// BIP-39 passphrases are distinct from OpenPGP and SLIP-39 passwords.
// Preserve their exact text, including case, whitespace and Unicode.
export function validateBip39PassphraseOptions({
  bip39PassphraseMode = 'none',
  bip39Passphrase = '',
} = {}) {
  if (!['none', 'separate', 'included'].includes(bip39PassphraseMode)) {
    throw new Error('Invalid BIP-39 passphrase backup mode.');
  }
  if (typeof bip39Passphrase !== 'string') {
    throw new Error('BIP-39 passphrase must be text.');
  }
  if (bip39PassphraseMode === 'included' && bip39Passphrase.length === 0) {
    throw new Error('Enter the BIP-39 passphrase to include in the backup.');
  }
  if (bip39PassphraseMode !== 'included' && bip39Passphrase !== '') {
    throw new Error('BIP-39 passphrase must be omitted when it is kept separately.');
  }
}

export function encodeBip39Backup(mnemonic, options = {}) {
  validateBip39PassphraseOptions(options);
  const { bip39PassphraseMode = 'none', bip39Passphrase = '' } = options;
  // Keep existing mnemonic-only backups compatible with older app versions.
  if (bip39PassphraseMode === 'none') return mnemonic;

  return JSON.stringify({
    type: 'glov-bip39-backup',
    version: 1,
    mnemonic,
    bip39PassphraseMode,
    ...(bip39PassphraseMode === 'included' ? { bip39Passphrase } : {}),
  });
}

export function decodeBip39Backup(secret) {
  if (!secret.trimStart().startsWith('{')) {
    // Older backups do not say whether the wallet uses a separate passphrase.
    return { mnemonic: secret.trim(), bip39PassphraseMode: 'unknown' };
  }

  try {
    const backup = JSON.parse(secret);
    if (
      backup.type !== 'glov-bip39-backup'
      || backup.version !== 1
      || typeof backup.mnemonic !== 'string'
      || !['separate', 'included'].includes(backup.bip39PassphraseMode)
      || (backup.bip39PassphraseMode === 'separate' && 'bip39Passphrase' in backup)
    ) {
      throw new Error('Unsupported backup payload.');
    }
    validateBip39PassphraseOptions(backup);
    return {
      mnemonic: backup.mnemonic,
      bip39PassphraseMode: backup.bip39PassphraseMode,
      ...(backup.bip39PassphraseMode === 'included'
        ? { bip39Passphrase: backup.bip39Passphrase }
        : {}),
    };
  } catch {
    const error = new Error('Invalid or unsupported BIP-39 backup payload.');
    error.code = 'INVALID_BIP39_BACKUP';
    throw error;
  }
}
