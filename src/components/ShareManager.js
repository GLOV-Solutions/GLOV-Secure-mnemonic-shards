/**
 * Share manager component
 * Responsible for generating shares, displaying them, copying, and downloading
 */

import QRCode from 'qrcode';
import { getElement, createElement, toggleElement, toggleClass, setHTML, setText, clearElement, addEvent } from '../utils/dom.js';
import { copyToClipboard, downloadFile, formatDateTime } from '../utils/helpers.js';
import { analyzePastedShareFormats, validateMnemonic, validateShareCollection, normalizeShardInput, wrapPlainShareForQr, wrapEncryptedShareForQr } from '../utils/validation.js';
import { SELECTORS, CSS_CLASSES, ERROR_MESSAGES, FILE_TEMPLATES } from '../constants/index.js';
import { t } from '../utils/i18n.js';
import { encryptWithPassword, decryptWithPassword, validatePasswordStrength, validatePasswordMatch } from '../utils/encryption.js';
import { passwordDialog } from './PasswordDialog.js';
import { exportShares, verifyGeneratedShares, prepareSharesForRecovery, recoverFromShares, SHARE_FORMAT } from '../formats/index.js';

const BUTTON_ICONS = {
  copy: `<svg viewBox="0 0 24 24" role="img" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`,
  copied: `<svg viewBox="0 0 24 24" role="img" aria-hidden="true"><path d="M20 6L9 17l-5-5"></path></svg>`,
  download: `<svg viewBox="0 0 24 24" role="img" aria-hidden="true"><path d="M12 3v12"></path><path d="M7 10l5 5 5-5"></path><path d="M5 21h14"></path></svg>`,
  qr: `<svg viewBox="0 0 24 24" role="img" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"></rect><rect x="14" y="3" width="7" height="7" rx="1"></rect><rect x="3" y="14" width="7" height="7" rx="1"></rect><path d="M14 14h3v3h-3z"></path><path d="M18 18h3v3h-3z"></path><path d="M17 14h4"></path><path d="M14 18v3"></path></svg>`,
};

export class ShareManager {
  constructor() {
    this.currentShares = [];
    this.currentThreshold = 0;
    this.currentTotal = 0;
    this.currentFormat = SHARE_FORMAT.GLOV_SECURE;
    this.selectedBackupFormat = SHARE_FORMAT.GLOV_SECURE;
    this.currentBip39PassphraseMode = 'none';
    this.copiedShares = new Set(); // Track indices of shares already copied
    this.isEncryptionEnabled = false; // Whether encryption is enabled
    this.encryptionPassword = ''; // Encryption password
    this.generation = 0;
    this.session = 0;
    this.qrWindows = new Set();
  }

  invalidateShares() {
    this.generation++;
    this.currentShares = [];
    this.currentThreshold = 0;
    this.currentTotal = 0;
    this.currentBip39PassphraseMode = 'none';
    this.copiedShares.clear();
    this.clearEncryptionPassword();
    for (const popup of this.qrWindows) popup.close();
    this.qrWindows.clear();
    clearElement(SELECTORS.SHARES_LIST);
    toggleElement(SELECTORS.SHARES_RESULT, false);
    toggleElement(SELECTORS.SUCCESS_ALERT, false);
  }

  setBackupFormat(format) {
    if (this.selectedBackupFormat !== format) this.invalidateShares();
    this.selectedBackupFormat = format === SHARE_FORMAT.SLIP39 ? SHARE_FORMAT.SLIP39 : SHARE_FORMAT.GLOV_SECURE;
    this.syncEncryptionSectionVisibility();
    this.syncBip39PassphraseUI();
  }

  initBip39PassphraseListeners() {
    const mode = getElement('#bip39PassphraseMode');
    const form = getElement('#bip39PassphraseFields');
    addEvent(mode, 'change', () => {
      this.invalidateShares();
      this.syncBip39PassphraseUI();
    });
    addEvent(form, 'input', () => this.invalidateShares());
    if (form) addEvent(form, 'submit', (event) => event.preventDefault());
    this.syncBip39PassphraseUI();
  }

  syncBip39PassphraseUI() {
    const mode = getElement('#bip39PassphraseMode')?.value || 'none';
    const isSlip39 = this.selectedBackupFormat === SHARE_FORMAT.SLIP39;
    const includedOption = getElement('#bip39PassphraseIncludedOption');
    if (includedOption) includedOption.disabled = isSlip39;
    toggleElement(getElement('#bip39PassphraseFields'), mode === 'included' && !isSlip39);
    toggleElement(getElement('#bip39PassphraseSeparateHint'), mode === 'separate');
    toggleElement(getElement('#bip39PassphraseFormatHint'), isSlip39 && mode !== 'none');
    // Never silently change an included backup into a separate one on format change.
    // Clear fields only when the user explicitly stops including the passphrase.
    if (mode !== 'included') this.clearBip39PassphraseInputs();
  }

  clearBip39PassphraseInputs() {
    for (const selector of ['#bip39Passphrase', '#bip39PassphraseConfirm']) {
      const input = getElement(selector);
      if (input) input.value = '';
    }
  }

  getBip39PassphraseOptions(format) {
    const bip39PassphraseMode = getElement('#bip39PassphraseMode')?.value || 'none';
    if (!['none', 'separate', 'included'].includes(bip39PassphraseMode)) {
      throw new Error(t('bip39Passphrase.invalidMode'));
    }
    if (bip39PassphraseMode !== 'included') return { bip39PassphraseMode };
    if (format === SHARE_FORMAT.SLIP39) throw new Error(t('bip39Passphrase.formatHint'));

    const bip39Passphrase = getElement('#bip39Passphrase')?.value;
    const confirmation = getElement('#bip39PassphraseConfirm')?.value;
    if (typeof bip39Passphrase !== 'string' || bip39Passphrase.length === 0) {
      throw new Error(t('bip39Passphrase.required'));
    }
    if (bip39Passphrase !== confirmation) throw new Error(t('bip39Passphrase.mismatch'));
    return { bip39PassphraseMode, bip39Passphrase };
  }

  getBip39BackupSummaryKey() {
    if (this.currentBip39PassphraseMode === 'included') return 'bip39Passphrase.summaryIncluded';
    if (this.currentBip39PassphraseMode === 'separate') return 'bip39Passphrase.summarySeparate';
    return 'bip39Passphrase.summaryNone';
  }

  syncEncryptionSectionVisibility() {
    const encryptionSection = getElement(SELECTORS.ENCRYPTION_SECTION);
    const enableEncryptionCheckbox = getElement(SELECTORS.ENABLE_ENCRYPTION);
    const encryptionFields = getElement(SELECTORS.ENCRYPTION_FIELDS);
    const isGlovMode = this.selectedBackupFormat === SHARE_FORMAT.GLOV_SECURE;

    if (encryptionSection) {
      toggleElement(encryptionSection, isGlovMode);
    }

    if (!isGlovMode) {
      this.isEncryptionEnabled = false;
      this.encryptionPassword = '';
      if (enableEncryptionCheckbox) {
        enableEncryptionCheckbox.checked = false;
        enableEncryptionCheckbox.disabled = true;
      }
      if (encryptionFields) {
        toggleElement(encryptionFields, false);
      }
      return;
    }

    if (enableEncryptionCheckbox) {
      enableEncryptionCheckbox.disabled = false;
    }
  }

  getShareMeta(shareContent) {
    try {
      const parsed = JSON.parse(atob(shareContent));
      if (parsed && parsed.index && parsed.threshold) {
        return parsed;
      }
    } catch {
      // ignore
    }
    return null;
  }

  /**
   * Initialize encryption-related listeners
   */
  initEncryptionListeners() {
    const encryptionForm = getElement('#encryptionForm');
    const enableEncryptionCheckbox = getElement(SELECTORS.ENABLE_ENCRYPTION);
    const encryptionFields = getElement(SELECTORS.ENCRYPTION_FIELDS);
    const encryptionPassword = getElement(SELECTORS.ENCRYPTION_PASSWORD);
    const confirmPassword = getElement(SELECTORS.CONFIRM_PASSWORD);
    const passwordStrength = getElement(SELECTORS.PASSWORD_STRENGTH);
    const passwordMatch = getElement(SELECTORS.PASSWORD_MATCH);

    if (!enableEncryptionCheckbox || !encryptionFields) return;

    if (encryptionForm) {
      addEvent(encryptionForm, 'submit', (e) => e.preventDefault());
    }

    // Toggle encryption options
    addEvent(enableEncryptionCheckbox, 'change', () => {
      this.isEncryptionEnabled = enableEncryptionCheckbox.checked;
      toggleElement(encryptionFields, this.isEncryptionEnabled);

      // If encryption is disabled, wipe password fields
      if (!this.isEncryptionEnabled) {
        if (encryptionPassword) encryptionPassword.value = '';
        if (confirmPassword) confirmPassword.value = '';
        if (passwordStrength) passwordStrength.textContent = '';
        if (passwordMatch) passwordMatch.textContent = '';
        this.encryptionPassword = '';
      }
    });

    // Password strength validation
    if (encryptionPassword && passwordStrength) {
      addEvent(encryptionPassword, 'input', () => {
        const password = encryptionPassword.value;
        if (password) {
          const validation = validatePasswordStrength(password);
          passwordStrength.textContent = validation.message;
          passwordStrength.className = `password-strength ${validation.strength}`;
        } else {
          passwordStrength.textContent = '';
        }

        // Check confirmation match
        this.checkPasswordMatch();
      });
    }

    // Confirm password validation
    if (confirmPassword && passwordMatch) {
      addEvent(confirmPassword, 'input', () => {
        this.checkPasswordMatch();
      });
    }
  }

  /**
   * Check if password and confirmation match
   */
  checkPasswordMatch() {
    const encryptionPassword = getElement(SELECTORS.ENCRYPTION_PASSWORD);
    const confirmPassword = getElement(SELECTORS.CONFIRM_PASSWORD);
    const passwordMatch = getElement(SELECTORS.PASSWORD_MATCH);

    if (!encryptionPassword || !confirmPassword || !passwordMatch) return;

    const password = encryptionPassword.value;
    const confirm = confirmPassword.value;

    if (confirm) {
      const validation = validatePasswordMatch(password, confirm);
      passwordMatch.textContent = validation.message;
      passwordMatch.className = `password-match ${validation.isValid ? 'valid' : 'invalid'}`;
    } else {
      passwordMatch.textContent = '';
    }
  }

  /**
   * Validate encryption settings
   * @returns {Object} result { isValid: boolean, error?: string }
   */
  validateEncryptionSettings() {
    if (!this.isEncryptionEnabled) {
      return { isValid: true };
    }

    const encryptionPassword = getElement(SELECTORS.ENCRYPTION_PASSWORD);
    const confirmPassword = getElement(SELECTORS.CONFIRM_PASSWORD);

    if (!encryptionPassword || !confirmPassword) {
      return { isValid: false, error: 'Missing encryption fields, please refresh and retry.' };
    }

    const password = encryptionPassword.value;
    const confirm = confirmPassword.value;

    // Strength check
    const strengthValidation = validatePasswordStrength(password);
    if (strengthValidation.strength === 'weak') {
      return { isValid: false, error: 'Password too weak. Use at least 8 characters with letters, numbers, and symbols.' };
    }

    // Match check
    const matchValidation = validatePasswordMatch(password, confirm);
    if (!matchValidation.isValid) {
      return { isValid: false, error: 'Passwords do not match.' };
    }

    this.encryptionPassword = password;
    return { isValid: true };
  }

  /**
   * Securely wipe in-memory encryption password
   */
  clearEncryptionPassword() {
    this.encryptionPassword = '';
  }

  clearUploadEncryptionPassword() {
    this.uploadEncryptionPassword = '';
  }

  /**
   * Generate shares
   * @param {string[]} words - mnemonic words
   * @param {number} totalShares - total number of shares
   * @param {number} threshold - shares required to recover
   * @returns {Promise<boolean>} success
   */
  async generateShares(words, totalShares, threshold, format = SHARE_FORMAT.GLOV_SECURE) {
    this.invalidateShares();
    const generation = this.generation;
    try {
      // Validate mnemonic
      const validation = validateMnemonic(words);
      if (!validation.isValid) {
        this.showError(validation.errors[0]);
        return false;
      }

      const normalizedFormat = format === SHARE_FORMAT.SLIP39 ? SHARE_FORMAT.SLIP39 : SHARE_FORMAT.GLOV_SECURE;
      const passphraseOptions = this.getBip39PassphraseOptions(normalizedFormat);
      const mnemonic = words.join(' ');
      const options = {
        mnemonic,
        total: totalShares,
        threshold,
        format: normalizedFormat,
        ...passphraseOptions,
      };
      const exportResult = await exportShares(options);
      if (generation !== this.generation) return false;
      const verified = await verifyGeneratedShares(exportResult.shares, options).catch(() => false);
      if (generation !== this.generation) return false;
      if (!verified) {
        this.showError(t('verificationFailed'));
        return false;
      }

      this.currentShares = exportResult.shares;
      this.currentThreshold = threshold;
      this.currentTotal = totalShares;
      this.currentFormat = normalizedFormat;
      this.currentBip39PassphraseMode = passphraseOptions.bip39PassphraseMode;
      this.displayShares();
      this.showSuccess(t('sharesVerified'));
      return true;
    } catch (error) {
      if (generation !== this.generation) return false;
      this.invalidateShares();
      this.showError(ERROR_MESSAGES.GENERATE_FAILED(error.message));
      return false;
    }
  }

  /**
   * Render shares list
   */
  displayShares() {
    const resultDiv = getElement(SELECTORS.SHARES_RESULT);
    const sharesList = getElement(SELECTORS.SHARES_LIST);
    const thresholdDisplay = getElement(SELECTORS.THRESHOLD_DISPLAY);

    if (!resultDiv || !sharesList || !thresholdDisplay) return;

    thresholdDisplay.textContent = this.currentThreshold;
    clearElement(sharesList);

    this.currentShares.forEach((share, index) => {
      const shareItem = this.createShareItem(share, index + 1);
      sharesList.appendChild(shareItem);
    });

    toggleElement(resultDiv, true);
    const summary = getElement('#bip39BackupSummary');
    if (summary) {
      summary.setAttribute('data-i18n', this.getBip39BackupSummaryKey());
      summary.textContent = t(this.getBip39BackupSummaryKey());
      toggleElement(summary, true);
    }
  }

  /**
   * Build a single share item row
   * @param {string} share - encoded share
   * @param {number} index - index of the share
   * @returns {Element}
   */
  createShareItem(share, index) {
    const shareItem = createElement('div', ['share-item']);

    const header = createElement('div', ['share-header']);

    const title = createElement('div', ['share-title']);
    title.textContent = t('share', index);

    const buttons = createElement('div', ['share-buttons']);

    const copyBtn = createElement('button', ['copy-btn']);
    copyBtn.type = 'button';
    copyBtn.classList.add('icon-action-btn');

    // If this share was already copied, keep the success state
    if (this.copiedShares.has(index)) {
      this.setIconButton(copyBtn, BUTTON_ICONS.copied, t('success.copySuccess'));
      toggleClass(copyBtn, CSS_CLASSES.COPIED, true);
    } else {
      this.setIconButton(copyBtn, BUTTON_ICONS.copy, t('copy'));
    }

    addEvent(copyBtn, 'click', () => this.copyShare(copyBtn, share, index));

    const downloadBtn = createElement('button', ['download-btn']);
    downloadBtn.type = 'button';
    downloadBtn.classList.add('icon-action-btn');
    this.setIconButton(downloadBtn, BUTTON_ICONS.download, t('download'));
    addEvent(downloadBtn, 'click', () => this.downloadShare(share, index));

    const qrBtn = createElement('button', ['download-btn']);
    qrBtn.type = 'button';
    qrBtn.classList.add('icon-action-btn');
    this.setIconButton(qrBtn, BUTTON_ICONS.qr, t('qr.button'));
    addEvent(qrBtn, 'click', () => this.showQrPrintView(share, index));

    buttons.appendChild(copyBtn);
    buttons.appendChild(downloadBtn);
    buttons.appendChild(qrBtn);

    header.appendChild(title);
    header.appendChild(buttons);

    const content = createElement('div', ['share-content']);
    content.textContent = share;

    shareItem.appendChild(header);
    shareItem.appendChild(content);

    return shareItem;
  }

  setIconButton(button, iconSvg, label) {
    if (!button) return;
    setHTML(button, `<span class="btn-icon">${iconSvg}</span>`);
    button.setAttribute('title', label);
    button.setAttribute('aria-label', label);
  }

  /**
   * Copy a share to clipboard
   * @param {Element} button
   * @param {string} shareContent
   * @param {number} shareIndex
   */
  async copyShare(button, shareContent, shareIndex) {
    if (!this.currentShares.includes(shareContent)) return;
    const generation = this.generation;
    const success = await copyToClipboard(shareContent);
    if (generation !== this.generation) return;

    if (success) {
      // Mark as copied (sticky)
      this.copiedShares.add(shareIndex);

      this.setIconButton(button, BUTTON_ICONS.copied, t('success.copySuccess'));
      toggleClass(button, CSS_CLASSES.COPIED, true);
    } else {
      this.showError(t('errors.copyFailed'));
    }
  }

  /**
   * Download a share (encrypted or plain)
   * @param {string} shareContent
   * @param {number} shareIndex
   */
  async downloadShare(shareContent, shareIndex) {
    if (this.currentShares[shareIndex - 1] !== shareContent) return;
    try {
      if (this.currentFormat === SHARE_FORMAT.SLIP39) {
        this.downloadStandardShare(shareContent, shareIndex);
        return;
      }

      const encryptionValidation = this.validateEncryptionSettings();

      if (this.isEncryptionEnabled && !encryptionValidation.isValid) {
        this.showError(encryptionValidation.error);
        return;
      }

      if (this.isEncryptionEnabled && encryptionValidation.isValid) {
        // Encrypted download
        await this.downloadEncryptedShare(shareContent, shareIndex);
      } else {
        // Plain download
        this.downloadStandardShare(shareContent, shareIndex);
      }
    } catch (error) {
      this.showError(t('errors.downloadFailed') + ': ' + error.message);
    }
  }

  /**
   * Download encrypted share
   * @param {string} shareContent
   * @param {number} shareIndex
   */
  async downloadEncryptedShare(shareContent, shareIndex) {
    try {
      // Progress info
      this.showInfo(t('encryption.encryptingShare', shareIndex));

      // Encrypt content
      const generation = this.generation;
      const encryptedContent = await encryptWithPassword(shareContent, this.encryptionPassword);
      if (generation !== this.generation) return;

      // Clear password as soon as possible
      this.clearEncryptionPassword();

      // .txt.gpg extension
      const filename = `${t('shareFilePrefix')}${shareIndex}.txt.gpg`;

      // Save raw GPG payload (no extra text)
      const success = downloadFile(encryptedContent, filename);

      if (success) {
        this.showSuccess(t('success.encryptedShareDownloaded', shareIndex));
      } else {
        this.showError(t('errors.downloadFailed'));
      }
    } catch (error) {
      // Always clear password even on failure
      this.clearEncryptionPassword();
      throw new Error(t('encryption.encryptionFailed') + ': ' + error.message);
    }
  }

  /**
   * Download plain (unencrypted) share
   * @param {string} shareContent
   * @param {number} shareIndex
   */
  downloadStandardShare(shareContent, shareIndex) {
    const fileExtension = 'txt';
    const filename = `${t('shareFilePrefix')}${shareIndex}.${fileExtension}`;

    // Include app info and safety tips
    const fileData = FILE_TEMPLATES.SHARE_CONTENT(shareIndex, shareContent);
    const fileContent = this.formatShareFileContent(fileData);

    const success = downloadFile(fileContent, filename);
    if (success) {
      this.showSuccess(t('success.shareDownloaded', shareIndex));
    } else {
      this.showError(t('errors.downloadFailed'));
    }
  }

  /**
   * Format the file content for a plain share
   * @param {Object} fileData
   * @returns {string}
   */
  formatShareFileContent(fileData) {
    let content = `${t('fileTemplate.appName')} ${t('share', fileData.index)}\n${'='.repeat(50)}\n\n`;

    content += `${t(this.getBip39BackupSummaryKey())}\n\n`;

    content += `${t('fileTemplate.shareContent')}:\n${fileData.content}\n\n${'='.repeat(50)}\n${t('fileTemplate.generatedTime')}: ${fileData.timestamp}\n\n${t(
      'fileTemplate.securityTips',
    )}:\n- ${t('fileTemplate.tip1')}\n- ${t('fileTemplate.tip2')}\n- ${t('fileTemplate.tip3')}`;

    return content;
  }

  /**
   * Validate pasted share input
   */
  validateShareInput() {
    const input = getElement(SELECTORS.RECOVER_INPUT);
    const statusDiv = getElement(SELECTORS.INPUT_STATUS);
    const recoverBtn = getElement(SELECTORS.RECOVER_BTN);

    if (!input || !statusDiv || !recoverBtn) {
      return;
    }

    const inputText = input.value.trim();

    if (!inputText) {
      this.updateStatus('waiting', t('waitingForInput'));
      recoverBtn.disabled = true;
      return;
    }

    const shareStrings = inputText
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    if (shareStrings.length === 0) {
      this.updateStatus('waiting', t('waitingForInput'));
      recoverBtn.disabled = true;
      return;
    }

    const formatAnalysis = analyzePastedShareFormats(shareStrings);
    if (formatAnalysis.isMixedPlainAndGpg) {
      this.updateStatus('invalid', t('errors.mixedPastedShareFormats'));
      recoverBtn.disabled = true;
      return;
    }
    if (formatAnalysis.plainCount === 0 && formatAnalysis.gpgCount > 0) {
      this.updateStatus('waiting', t('encryption.passwordRequired'));
      recoverBtn.disabled = false;
      return;
    }
    if (formatAnalysis.plainCount === 0 && formatAnalysis.gpgCount === 0 && formatAnalysis.unknownCount > 0) {
      this.updateStatus('invalid', t('errors.invalidShareFormat'));
      recoverBtn.disabled = true;
      return;
    }

    const normalizedEntries = shareStrings.map((line) => normalizeShardInput(line));
    if (normalizedEntries.some((entry) => !entry.isValid && entry.type === 'invalid')) {
      this.updateStatus('invalid', t('errors.invalidShareFormat'));
      recoverBtn.disabled = true;
      return;
    }

    const plainCandidates = normalizedEntries
      .filter((entry) => entry.isValid && entry.type === 'plain')
      .map((entry) => entry.value);

    const validation = validateShareCollection(plainCandidates);

      if (!validation.isValid) {
        if (validation.validCount === 0) {
          this.updateStatus('invalid', t('errors.invalidShareFormat'));
        } else if (validation.errors && validation.errors.some((error) => /duplicate/i.test(error))) {
          // Language-neutral duplicate detection
          this.updateStatus('invalid', t('errors.duplicateShares'));
        } else if (validation.errors && validation.errors.some((error) => /set identifier|same set/i.test(error))) {
          this.updateStatus('invalid', t('errors.inconsistentShareSet'));
        } else {
          this.updateStatus('insufficient', t('errors.insufficientShares', validation.threshold, validation.validCount));
        }
      recoverBtn.disabled = true;
    } else {
      this.updateStatus('valid', t('info.validShares', validation.validCount, validation.threshold));
      recoverBtn.disabled = false;
    }
  }

  /**
   * Recover mnemonic from pasted input
   * @returns {Promise<boolean>}
   */
  async recoverMnemonic() {
    const input = getElement(SELECTORS.RECOVER_INPUT);
    const resultDiv = getElement(SELECTORS.RECOVER_RESULT);
    const recoverBtn = getElement(SELECTORS.RECOVER_BTN);

    if (!input || !resultDiv || !recoverBtn) {
      return false;
    }

    const inputText = input.value.trim();

    if (!inputText) {
      this.showError(ERROR_MESSAGES.EMPTY_WORDS);
      return false;
    }

    // Show processing state
    recoverBtn.disabled = true;
    recoverBtn.textContent = t('info.recovering');

    try {
      await this.recoverAndDisplay([inputText]);
      return true;
    } catch (error) {
      this.displayRecoveryFailure(error);
      return false;
    } finally {
      // Restore button state
      recoverBtn.disabled = false;
      recoverBtn.textContent = t('recoverBtn');
      // Wipe any upload password cache
      this.clearUploadEncryptionPassword();
    }
  }

  /**
   * Recover mnemonic from a provided array of shares
   * @param {Array} shares
   * @param {string} encryptionPassword (deprecated; password is gathered via dialog)
   * @returns {Promise<boolean>}
   */
  async recoverMnemonicWithShares(shares, encryptionPassword) {
    const resultDiv = getElement(SELECTORS.RECOVER_RESULT);
    const recoverBtn = getElement(SELECTORS.RECOVER_BTN);

    if (!resultDiv || !recoverBtn) {
      return false;
    }

    if (!shares || shares.length === 0) {
      this.showError(ERROR_MESSAGES.EMPTY_WORDS);
      return false;
    }

    // Show processing state
    recoverBtn.disabled = true;
    recoverBtn.textContent = t('info.recovering');

    try {
      const rawShares = (Array.isArray(shares) ? shares : [])
        .map((share) => {
          if (typeof share === 'string') return share.trim();
          if (share && typeof share === 'object' && typeof share.rawShare === 'string') {
            return share.rawShare.trim();
          }
          return '';
        })
        .filter((share) => share.length > 0);

      if (rawShares.length === 0) {
        throw new Error(t('errors.noValidShares'));
      }

      await this.recoverAndDisplay(rawShares);
      return true;
    } catch (error) {
      this.displayRecoveryFailure(error);
      return false;
    } finally {
      // Restore button state
      recoverBtn.disabled = false;
      recoverBtn.textContent = t('recoverBtn');
      // Wipe any upload password cache
      this.clearUploadEncryptionPassword();
    }
  }

  /**
   * Show recovery result
   * @param {string} mnemonic
   * @param {number} usedShares
   * @param {number} threshold
   */
  displayRecoverResult(mnemonic, usedShares, threshold, backup = {}) {
    // Decide which tab result area to use
    const activeTabBtn = getElement('.tab-btn.active');
    let resultDiv;

    if (activeTabBtn && activeTabBtn.id === 'pasteTabBtn') {
      resultDiv = getElement(SELECTORS.PASTE_RECOVER_RESULT);
    } else if (activeTabBtn && activeTabBtn.id === 'uploadTabBtn') {
      resultDiv = getElement(SELECTORS.UPLOAD_RECOVER_RESULT);
    } else {
      // Fallback
      resultDiv = getElement(SELECTORS.RECOVER_RESULT);
    }

    if (!resultDiv) return;

    // Wrap words for styling
    const words = mnemonic
      .split(' ')
      .map((word) => `<span class="word">${word}</span>`)
      .join(' ');

    const resultHTML = `
      <div class="alert alert-success">
        <strong>${t('success.recoverySuccess')}</strong><br>
        <strong>${t('mnemonic')}:</strong><br>
        <span class="recovered-mnemonic">${words}</span><br>
        <strong>${t('sharesUsed')}:</strong> ${usedShares} ${t('shares')} (${t('need')} ${threshold} ${t('shares')})<br>
        <strong>${t('recoveryTime')}:</strong> ${formatDateTime()}
      </div>
    `;

    setHTML(resultDiv, resultHTML);
    this.displayRecoveredPassphrase(resultDiv, backup);
  }

  displayRecoveredPassphrase(resultDiv, backup) {
    const section = createElement('div', ['recovered-passphrase']);
    const hint = createElement('p');
    const included = backup.bip39PassphraseMode === 'included';
    const hintKey = included
      ? 'bip39Passphrase.recoveredIncluded'
      : backup.bip39PassphraseMode === 'separate'
        ? 'bip39Passphrase.recoveredSeparate'
        : 'bip39Passphrase.recoveredUnknown';
    hint.setAttribute('data-i18n', hintKey);
    hint.textContent = t(hintKey);
    section.appendChild(hint);

    if (included) {
      const value = createElement('pre', ['recovered-passphrase-value']);
      value.textContent = backup.bip39Passphrase;
      value.id = `${resultDiv.id || 'recovery'}-bip39-passphrase`;
      toggleElement(value, false);

      const reveal = createElement('button', ['download-btn']);
      reveal.type = 'button';
      reveal.setAttribute('data-i18n', 'bip39Passphrase.show');
      reveal.textContent = t('bip39Passphrase.show');
      reveal.setAttribute('aria-controls', value.id);
      reveal.setAttribute('aria-expanded', 'false');
      addEvent(reveal, 'click', () => {
        const visible = value.style.display === 'none';
        toggleElement(value, visible);
        const key = visible ? 'bip39Passphrase.hide' : 'bip39Passphrase.show';
        reveal.setAttribute('data-i18n', key);
        reveal.textContent = t(key);
        reveal.setAttribute('aria-expanded', String(visible));
      });

      const copy = createElement('button', ['copy-btn']);
      copy.type = 'button';
      copy.setAttribute('data-i18n', 'bip39Passphrase.copy');
      copy.textContent = t('bip39Passphrase.copy');
      addEvent(copy, 'click', async () => {
        if (await copyToClipboard(backup.bip39Passphrase)) {
          this.showSuccess(t('success.copySuccess'));
        } else {
          this.showError(t('errors.copyFailed'));
        }
      });
      section.appendChild(reveal);
      section.appendChild(copy);
      section.appendChild(value);
    }
    resultDiv.appendChild(section);
  }

  /**
   * Show recovery error
   * @param {string} errorMessage
   */
  displayRecoverError(errorMessage) {
    // Decide which tab result area to use
    const activeTabBtn = getElement('.tab-btn.active');
    let resultDiv;

    if (activeTabBtn && activeTabBtn.id === 'pasteTabBtn') {
      resultDiv = getElement(SELECTORS.PASTE_RECOVER_RESULT);
    } else if (activeTabBtn && activeTabBtn.id === 'uploadTabBtn') {
      resultDiv = getElement(SELECTORS.UPLOAD_RECOVER_RESULT);
    } else {
      // Fallback
      resultDiv = getElement(SELECTORS.RECOVER_RESULT);
    }

    if (!resultDiv) return;

    // Clear previous content
    clearElement(resultDiv);

    // Build a safe DOM structure
    const alertDiv = document.createElement('div');
    alertDiv.className = 'alert alert-error';

    const strongElement = document.createElement('strong');
    strongElement.textContent = t('errors.recoveryFailed');
    alertDiv.appendChild(strongElement);

    const errorTextSpan = document.createElement('span');
    errorTextSpan.textContent = errorMessage;
    alertDiv.appendChild(errorTextSpan);

    alertDiv.appendChild(document.createElement('br'));

    const smallElement = document.createElement('small');
    smallElement.textContent = this.getRecoveryErrorHint(errorMessage);
    alertDiv.appendChild(smallElement);

    resultDiv.appendChild(alertDiv);
  }

  getRecoveryErrorHint(errorMessage) {
    if (/set identifier|same set/i.test(errorMessage)) {
      return t('errors.inconsistentShareSet');
    }
    if (/cannot mix glov secure shards and slip-39 shares/i.test(errorMessage)) {
      return t('errors.mixedGlovAndSlip39');
    }
    if (/cannot mix incompatible slip-39 share sets/i.test(errorMessage)) {
      return t('errors.incompatibleSlip39Sets');
    }
    if (/plain shares and GPG|plain share files and GPG/i.test(errorMessage)) {
      return errorMessage;
    }
    if (/invalid password|wrong password/i.test(errorMessage)) {
      return t('encryption.invalidPassword');
    }
    if (/password is required|required for decryption|mot de passe/i.test(errorMessage)) {
      return t('encryption.passwordRequired');
    }
    if (/no valid shard data found|no valid shares detected/i.test(errorMessage)) {
      return t('errors.noValidShares');
    }
    if (/invalid share format|invalid shard format|invalid share payload|invalid share data encoding/i.test(errorMessage)) {
      return t('errors.invalidShareFormat');
    }
    return t('errors.checkShareFormat');
  }

  /**
   * Update input status UI
   * @param {string} status
   * @param {string} message
   */
  updateStatus(status, message) {
    const statusDiv = getElement(SELECTORS.INPUT_STATUS);
    if (!statusDiv) return;

    // Reset all status classes
    statusDiv.className = 'input-status';

    // Add new one
    toggleClass(statusDiv, `input-${status}`, true);

    // Set message
    statusDiv.textContent = '';
    const statusText = document.createElement('span');
    statusText.className = 'status-text';
    statusText.textContent = message;
    statusDiv.appendChild(statusText);
  }

  /**
   * Show success alert
   * @param {string} message
   */
  showSuccess(message) {
    this.showAlert('success', message);
  }

  /**
   * Show error alert
   * @param {string} message
   */
  showError(message) {
    this.showAlert('error', message);
  }

  /**
   * Show info alert
   * @param {string} message
   */
  showInfo(message) {
    this.showAlert('info', message);
  }

  /**
   * Generic alert helper
   * @param {'success'|'error'|'info'} type
   * @param {string} message
   */
  showAlert(type, message) {
    // Hide all standard alerts
    this.hideAllAlerts();

    let alertElement;
    switch (type) {
      case 'success':
        alertElement = getElement(SELECTORS.SUCCESS_ALERT);
        break;
      case 'error':
        alertElement = getElement(SELECTORS.GENERAL_ERROR_ALERT);
        break;
      case 'info':
        // Create a temporary info alert
        alertElement = document.createElement('div');
        alertElement.className = 'alert alert-info';
        alertElement.style.display = 'none';
        const container = getElement('.main-content');
        if (container) {
          container.appendChild(alertElement);
        }
        break;
      default:
        alertElement = getElement(SELECTORS.GENERAL_ERROR_ALERT);
        break;
    }

    if (alertElement) {
      setText(alertElement, message);
      toggleElement(alertElement, true);

      // Auto-hide after 3s
      setTimeout(() => {
        toggleElement(alertElement, false);
        // Remove temporary info element
        if (type === 'info' && alertElement.parentNode) {
          alertElement.parentNode.removeChild(alertElement);
        }
      }, 3000);
    }
  }

  /**
   * Hide all built-in alerts
   */
  hideAllAlerts() {
    const alerts = [SELECTORS.INPUT_ERROR_ALERT, SELECTORS.DUPLICATE_ALERT, SELECTORS.GENERAL_ERROR_ALERT, SELECTORS.SUCCESS_ALERT];

    alerts.forEach((selector) => {
      const alert = getElement(selector);
      if (alert) {
        toggleElement(alert, false);
      }
    });
  }

  /**
   * Ask password via dialog
   * @param {boolean} isRetry
   * @returns {Promise<string>}
   */
  async getPasswordFromDialog(isRetry = false) {
    return await passwordDialog.show(isRetry);
  }

  async recoverAndDisplay(rawShares) {
    const session = this.session;
    const finalShares = await this.resolveRecoveryShares(rawShares);
    if (session !== this.session) return;
    const recovered = await recoverFromShares({
      shares: finalShares,
      password: '',
    });

    if (session !== this.session) return;
    this.displayRecoverResult(
      recovered.mnemonic,
      recovered.usedShares || finalShares.length,
      recovered.threshold || finalShares.length,
      recovered,
    );
  }

  async resolveRecoveryShares(rawShares) {
    const prepared = prepareSharesForRecovery(rawShares);

    if (prepared.shares.length === 0) {
      throw new Error(t('errors.noValidShares'));
    }

    if (!prepared.isEncrypted) {
      return prepared.shares;
    }

    const session = this.session;
    let password;
    try {
      password = await this.getPasswordFromDialog(false);
    } catch {
      throw new Error(t('encryption.passwordRequired'));
    }

    this.showInfo(t('encryption.decryptingShares'));
    const decryptedShares = [];

    for (const encryptedShare of prepared.shares) {
      if (session !== this.session) return [];
      try {
        decryptedShares.push(await decryptWithPassword(encryptedShare, password));
      } catch (error) {
        if (!/invalid password|wrong password/i.test(error.message || '')) continue;

        try {
          if (session !== this.session) return [];
          password = await this.getPasswordFromDialog(true);
          decryptedShares.push(await decryptWithPassword(encryptedShare, password));
        } catch (retryError) {
          if (/invalid password|wrong password/i.test(retryError.message || '')) {
            throw new Error(t('encryption.invalidPassword'));
          }
        }
      }
    }

    if (decryptedShares.length === 0) {
      throw new Error(t('encryption.decryptionFailed') + t('errors.noValidShares'));
    }

    return decryptedShares;
  }

  displayRecoveryFailure(error) {
    const message = error?.message || t('errors.invalidShareFormat');
    if (error?.code === 'INVALID_RECOVERED_MNEMONIC_CHECKSUM') {
      this.displayRecoverError(t('errors.invalidMnemonicChecksum'));
    } else if (error?.code === 'INVALID_RECOVERED_MNEMONIC' || error?.code === 'INVALID_BIP39_BACKUP') {
      this.displayRecoverError(t('errors.invalidShareFormat'));
    } else if (/cannot mix glov secure shards and slip-39 shares/i.test(message)) {
      this.displayRecoverError(t('errors.mixedGlovAndSlip39'));
    } else if (/cannot mix incompatible slip-39 share sets/i.test(message)) {
      this.displayRecoverError(t('errors.incompatibleSlip39Sets'));
    } else if (/plain shares and GPG shares/i.test(message)) {
      this.displayRecoverError(t('errors.mixedPastedShareFormats'));
    } else {
      this.displayRecoverError(message);
    }
  }

  getShortSetId(setId) {
    if (typeof setId !== 'string' || !setId.trim()) return 'N/A';
    const value = setId.trim();
    if (value.length <= 12) return value;
    return `${value.slice(0, 8)}...${value.slice(-4)}`;
  }

  getQrSecurityWarning() {
    return t('qr.securityWarning');
  }

  async buildQrPayload(shareContent) {
    if (this.currentFormat === SHARE_FORMAT.SLIP39) {
      return {
        payload: shareContent,
        isEncryptedQr: false,
        recommendation: t('backupFormatSlip39'),
      };
    }

    if (this.isEncryptionEnabled) {
      const encryptionValidation = this.validateEncryptionSettings();
      if (!encryptionValidation.isValid) {
        throw new Error(encryptionValidation.error);
      }

      const encrypted = await encryptWithPassword(shareContent, this.encryptionPassword);
      this.clearEncryptionPassword();

      return {
        payload: wrapEncryptedShareForQr(encrypted),
        isEncryptedQr: true,
        recommendation: t('qr.recommendationEncrypted'),
      };
    }

    return {
      payload: wrapPlainShareForQr(shareContent),
      isEncryptedQr: false,
      recommendation: t('qr.recommendationPlain'),
    };
  }

  async showQrPrintView(shareContent, shareIndex) {
    if (this.currentShares[shareIndex - 1] !== shareContent) return;
    const generation = this.generation;
    const popup = window.open('', '_blank', 'width=900,height=980');
    if (!popup) {
      this.showError(`${t('qr.errorPrefix')}: ${t('qr.popupBlocked')}`);
      return;
    }

    this.qrWindows.add(popup);
    popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${t('qr.popupLoadingTitle')}</title></head><body style="font-family:Arial,sans-serif;padding:24px;">${t('qr.popupLoadingBody')}</body></html>`);
    popup.document.close();

    try {
      const meta = this.currentFormat === SHARE_FORMAT.GLOV_SECURE
        ? this.getShareMeta(shareContent)
        : {
          index: shareIndex,
          total: this.currentTotal || this.currentShares.length,
          threshold: this.currentThreshold,
          setId: 'SLIP39',
        };

      if (!meta) {
        throw new Error(t('qr.invalidPayload'));
      }

      const qrData = await this.buildQrPayload(shareContent);
      const qrDataUrl = await QRCode.toDataURL(qrData.payload, {
        errorCorrectionLevel: 'M',
        width: 320,
        margin: 1,
      });

      if (generation !== this.generation || popup.closed) return;
      const warning = this.getQrSecurityWarning();
      const setId = this.getShortSetId(meta.setId);
      const safePayload = qrData.payload.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const safeWarning = warning.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const mode = qrData.isEncryptedQr ? t('qr.modeEncrypted') : t('qr.modePlain');

      popup.document.write(`<!doctype html>
<html lang="${document.documentElement.getAttribute('lang') || 'en'}">
<head>
  <meta charset="utf-8" />
  <title>${t('qr.popupDocumentTitle')}</title>
  <style>
    body { font-family: Arial, sans-serif; color: #111; margin: 18px; }
    .sheet { max-width: 760px; margin: 0 auto; border: 1px solid #ddd; border-radius: 12px; padding: 18px; }
    h1 { font-size: 24px; margin: 0 0 6px; }
    .mode { font-size: 13px; color: #444; margin-bottom: 10px; }
    .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 14px; font-size: 14px; margin: 10px 0 12px; }
    .meta strong { font-weight: 700; }
    .qr { text-align: center; margin: 16px 0; }
    .payload { font-family: monospace; font-size: 12px; word-break: break-all; background: #f8f8f8; border: 1px solid #ececec; border-radius: 8px; padding: 10px; }
    .warn { margin-top: 14px; background: #fff4d6; border: 1px solid #f1d183; border-radius: 8px; padding: 10px; font-size: 13px; }
    .actions { margin-top: 16px; text-align: center; }
    button { padding: 9px 14px; border-radius: 8px; border: 1px solid #bbb; background: #fff; cursor: pointer; margin: 0 6px; }
    @media print { .actions { display: none; } body { margin: 0; } .sheet { border: none; } }
  </style>
</head>
<body>
  <div class="sheet">
    <h1>${t('qr.popupHeading')}</h1>
    <div class="mode"><strong>${mode}</strong> — ${qrData.recommendation}</div>
    <p>${t(this.getBip39BackupSummaryKey())}</p>
    <div class="meta">
      <div><strong>${t('qr.shardNumberLabel')}</strong> ${meta.index || shareIndex}</div>
      <div><strong>${t('qr.totalShardsLabel')}</strong> ${meta.total || t('qr.notAvailable')}</div>
      <div><strong>${t('qr.thresholdLabel')}</strong> ${meta.threshold}</div>
      <div><strong>${t('qr.setIdLabel')}</strong> ${setId}</div>
      <div><strong>${t('qr.generationDateLabel')}</strong> ${formatDateTime()}</div>
    </div>
    <div class="qr"><img src="${qrDataUrl}" alt="${t('qr.qrAlt')}" /></div>
    <div class="payload">${safePayload}</div>
    <div class="warn"><strong>${t('qr.securityWarningLabel')}</strong> ${safeWarning}</div>
    <div class="actions">
      <button id="qrPrintBtn" type="button">${t('qr.printButton')}</button>
      <button id="qrCloseBtn" type="button">${t('qr.closeButton')}</button>
    </div>
  </div>
</body>
</html>`);
      const printBtn = popup.document.getElementById('qrPrintBtn');
      const closeBtn = popup.document.getElementById('qrCloseBtn');
      if (printBtn) {
        printBtn.addEventListener('click', () => popup.print());
      }
      if (closeBtn) {
        closeBtn.addEventListener('click', () => popup.close());
      }
      popup.document.close();
    } catch (error) {
      if (generation !== this.generation || popup.closed) return;
      this.showError(`${t('qr.errorPrefix')}: ${error.message}`);
      const safeError = String(error.message || t('qr.invalidPayload'))
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${t('qr.errorTitle')}</title></head><body style="font-family:Arial,sans-serif;padding:24px;"><h2>${t('qr.errorTitle')}</h2><p>${safeError}</p><button id="qrErrorCloseBtn" type="button">${t('qr.closeButton')}</button></body></html>`);
      const errorCloseBtn = popup.document.getElementById('qrErrorCloseBtn');
      if (errorCloseBtn) {
        errorCloseBtn.addEventListener('click', () => popup.close());
      }
      popup.document.close();
    } finally {
      this.clearEncryptionPassword();
    }
  }

  /**
   * Cleanup resources
   */
  clearSession() {
    this.session++;
    this.invalidateShares();
    this.clearBip39PassphraseInputs();
    this.clearUploadEncryptionPassword();
    if (passwordDialog.isDialogVisible()) passwordDialog.handleCancel();
  }
}
