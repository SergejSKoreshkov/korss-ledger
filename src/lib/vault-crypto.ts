const keyPrefix = 'ledger-v1.';
const encoder = new TextEncoder();
const authContext = 'Korss Ledger authentication v1';

export function encodeKey(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeKey(value: string) {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
}

export function authPayload(intent: 'register' | 'login', publicKey: string, nonce: string) {
  return encoder.encode(JSON.stringify([authContext, intent, publicKey, nonce]));
}

function webCrypto() {
  if (!globalThis.crypto?.subtle) throw Error('Open Korss Ledger over HTTPS or on localhost to use your private key.');
  return globalThis.crypto.subtle;
}

export async function generatePrivateKey() {
  const subtle = webCrypto();
  const pair = await subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(await subtle.exportKey('pkcs8', pair.privateKey));
  try {
    return keyPrefix + encodeKey(pkcs8);
  } finally {
    pkcs8.fill(0);
  }
}

export async function unlockKey(value: string) {
  const subtle = webCrypto();
  const code = value.trim();
  if (!/^ledger-v1\.[A-Za-z0-9_-]{64}$/.test(code)) throw Error('Enter a valid Korss Ledger private key.');
  const raw = decodeKey(code.slice(keyPrefix.length));
  try {
    const exported = await subtle.importKey('pkcs8', raw, 'Ed25519', true, ['sign']);
    const {x: publicKey} = await subtle.exportKey('jwk', exported);
    if (!publicKey) throw Error('Unable to derive the public key.');
    const signingKey = await subtle.importKey('pkcs8', raw, 'Ed25519', false, ['sign']);
    const material = await subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
    const encryptionKey = await subtle.deriveKey({
      name: 'HKDF', hash: 'SHA-256',
      salt: encoder.encode('Korss Ledger vault v1'),
      info: encoder.encode('AES-GCM workspace key')
    }, material, {name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt']);
    return {publicKey, signingKey, encryptionKey};
  } finally {
    raw.fill(0);
  }
}

export type UnlockedKey = Awaited<ReturnType<typeof unlockKey>>;
export type VaultKey = Pick<UnlockedKey, 'publicKey' | 'encryptionKey'>;

function additionalData(publicKey: string, revision: number) {
  return encoder.encode(JSON.stringify(['Korss Ledger workspace v1', publicKey, revision]));
}

export async function sealVault(key: VaultKey, revision: number, data: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const compressed = new Blob([JSON.stringify(data)]).stream().pipeThrough(new CompressionStream('gzip'));
  const encrypted = new Uint8Array(await webCrypto().encrypt({
    name: 'AES-GCM', iv, additionalData: additionalData(key.publicKey, revision)
  }, key.encryptionKey, await new Response(compressed).arrayBuffer()));
  const envelope = new Uint8Array(12 + encrypted.length);
  envelope.set(iv);
  envelope.set(encrypted, 12);
  return envelope;
}

export async function openVault(key: VaultKey, revision: number, envelope: ArrayBuffer) {
  const decrypted = await webCrypto().decrypt({
    name: 'AES-GCM', iv: envelope.slice(0, 12), additionalData: additionalData(key.publicKey, revision)
  }, key.encryptionKey, envelope.slice(12));
  const stream = new Blob([decrypted]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(stream).text()) as unknown;
}
