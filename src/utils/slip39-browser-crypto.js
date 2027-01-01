import { hmac } from '@noble/hashes/hmac';
import { pbkdf2 } from '@noble/hashes/pbkdf2';
import { sha256 } from '@noble/hashes/sha256';

// Keep the synchronous API used by slip39 while leaving its share format intact.
export function randomBytes(length) {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

function requireSha256(algorithm) {
  if (algorithm !== 'sha256') {
    throw new Error('Unsupported SLIP-39 digest');
  }
}

export function pbkdf2Sync(password, salt, iterations, length, algorithm) {
  requireSha256(algorithm);
  return pbkdf2(sha256, password, salt, { c: iterations, dkLen: length });
}

export function createHmac(algorithm, key) {
  requireSha256(algorithm);
  return hmac.create(sha256, key);
}
