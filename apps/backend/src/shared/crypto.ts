import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  timingSafeEqual,
  verify,
  type KeyObject,
} from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { env } from '../config/env.js';
import { logger } from './logger.js';

export function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function randomId(bytes = 16): string {
  return randomBytes(bytes).toString('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** تشفير AES-256-GCM للأسرار المخزنة (مفاتيح MFA مثلاً) */
export function encryptString(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', env.ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

export function decryptString(payload: string): string {
  const buffer = Buffer.from(payload, 'base64');
  const iv = buffer.subarray(0, 12);
  const tag = buffer.subarray(12, 28);
  const encrypted = buffer.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', env.ENCRYPTION_KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

// ---------------------------------------------------------------------------
// توقيع مخصصات الأجهزة بمفتاح Ed25519 غير متماثل
// ---------------------------------------------------------------------------

interface AllocationKeys {
  privateKey: KeyObject;
  publicKeyPem: string;
}

let cachedKeys: AllocationKeys | null = null;

export function getAllocationKeys(): AllocationKeys {
  if (cachedKeys) return cachedKeys;

  let privatePem: string;
  if (env.ALLOCATION_PRIVATE_KEY) {
    privatePem = Buffer.from(env.ALLOCATION_PRIVATE_KEY, 'base64').toString('utf8');
  } else {
    const keyDir = path.resolve(process.cwd(), 'data', 'keys');
    const keyPath = path.join(keyDir, 'allocation-ed25519.pem');
    if (existsSync(keyPath)) {
      privatePem = readFileSync(keyPath, 'utf8');
    } else {
      mkdirSync(keyDir, { recursive: true });
      const pair = generateKeyPairSync('ed25519');
      privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
      writeFileSync(keyPath, privatePem, { mode: 0o600 });
      logger.warn(
        { keyPath },
        'تم توليد مفتاح توقيع مخصصات محلي. في الإنتاج يجب ضبط ALLOCATION_PRIVATE_KEY ومشاركته بين النسخ',
      );
    }
  }

  const privateKey = createPrivateKey(privatePem);
  const publicKeyPem = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString();
  cachedKeys = { privateKey, publicKeyPem };
  return cachedKeys;
}

export function signAllocationPayload(payload: string): string {
  const { privateKey } = getAllocationKeys();
  return sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64');
}

export function verifyAllocationSignature(payload: string, signature: string, publicKeyPem: string): boolean {
  try {
    const publicKey = createPublicKey(publicKeyPem);
    return verify(null, Buffer.from(payload, 'utf8'), publicKey, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

export function getPublicKeyPem(): string {
  return getAllocationKeys().publicKeyPem;
}
