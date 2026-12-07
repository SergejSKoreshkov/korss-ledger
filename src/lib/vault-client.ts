import {authPayload, encodeKey, openVault, sealVault, unlockKey, type VaultKey} from './vault-crypto';
import {emptyWorkspace, type VaultWorkspace} from './vault-workspace';
import {vaultPartSize, vaultSizeLimit} from './vault-transfer';
import {clearCachedVault, readCachedVault, writeCachedVault} from './vault-cache';

type Snapshot = {revision: number; workspace: VaultWorkspace};
export type ClientVault = ReturnType<typeof createClientVault>;

async function post(path: string, body?: unknown) {
  const response = await fetch('/api/auth/' + path, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error ?? 'Authentication failed.');
  return result;
}

export async function connectVault(privateKey: string, intent: 'register' | 'login', onLock: () => void, invite?: string) {
  const {publicKey, signingKey, encryptionKey} = await unlockKey(privateKey);
  const {nonce} = await post('challenge', {publicKey, intent, ...(invite ? {invite} : {})});
  const proof = await crypto.subtle.sign('Ed25519', signingKey, authPayload(intent, publicKey, nonce));
  await post('verify', {publicKey, intent, nonce, proof: encodeKey(new Uint8Array(proof))});
  return createClientVault({publicKey, encryptionKey}, onLock);
}

function createClientVault(key: VaultKey, onLock: () => void) {
  const accountId = key.publicKey;
  let snapshot: Snapshot | undefined;
  let unlocked: VaultKey | undefined = key;
  let pending: Promise<unknown> = Promise.resolve();
  const controller = new AbortController();

  function lock() {
    unlocked = undefined;
    snapshot = undefined;
    controller.abort();
    onLock();
  }

  function requireKey() {
    if (!unlocked) throw Error('Unlock Korss Ledger to continue.');
    return unlocked;
  }

  async function check(response: Response) {
    if (response.status === 401) {
      lock();
      throw Error('Unlock Korss Ledger to continue.');
    }
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw Error(body?.error ?? 'Could not transfer the encrypted workspace. Try again.');
    }
  }

  function api(path: string, init?: RequestInit) {
    return fetch('/api/vault' + path, {...init, signal: controller.signal, cache: 'no-store', headers: {
      'X-Ledger-Account': requireKey().publicKey, ...init?.headers
    }});
  }

  async function load() {
    const key = requireKey();
    const headers: Record<string, string> = {};
    if (snapshot) headers['If-None-Match'] = '"' + snapshot.revision + '"';
    const response = await api('', {headers});
    if (response.status === 304 && snapshot) return snapshot;
    await check(response);
    const {revision, size} = await response.json() as {revision: number; size: number};
    let workspace: unknown = size > 0 ? undefined : emptyWorkspace();
    if (size > 0) {
      if (!Number.isSafeInteger(size) || size > vaultSizeLimit) throw Error('Invalid encrypted workspace size.');
      const cached = await readCachedVault(accountId, revision);
      if (cached && cached.byteLength === size) {
        try {
          workspace = await openVault(key, revision, cached);
        } catch {
          workspace = undefined;
          await clearCachedVault(accountId);
        }
      }
    }
    if (size > 0 && workspace === undefined) {
      const ciphertext = new Uint8Array(size);
      for (let offset = 0, index = 0; offset < size; offset += vaultPartSize, index++) {
        const response = await api('/parts/' + revision + '/' + index);
        await check(response);
        const part = new Uint8Array(await response.arrayBuffer());
        if (part.length !== Math.min(size - offset, vaultPartSize)) throw Error('Invalid encrypted workspace part.');
        ciphertext.set(part, offset);
      }
      workspace = await openVault(key, revision, ciphertext.buffer);
      void writeCachedVault(accountId, revision, ciphertext);
    }
    if (!workspace || typeof workspace !== 'object' || !('version' in workspace) || workspace.version !== 1) {
      throw Error('This workspace uses an unsupported format.');
    }
    requireKey();
    snapshot = {workspace: workspace as VaultWorkspace, revision};
    return snapshot;
  }

  function queue<T>(task: () => Promise<T>) {
    const result = pending.then(task);
    pending = result.catch(() => undefined);
    return result;
  }

  function read<T>(operation: (workspace: VaultWorkspace) => T) {
    return queue(async () => operation((await load()).workspace));
  }

  function update<T>(operation: (workspace: VaultWorkspace) => T | Promise<T>) {
    return queue(async () => {
      const current = await load();
      const workspace = structuredClone(current.workspace);
      const result = await operation(workspace);
      const key = requireKey();
      const revision = current.revision + 1;
      const ciphertext = await sealVault(key, revision, workspace);
      if (ciphertext.length > vaultSizeLimit) throw Error('The encrypted workspace exceeds 64 MiB.');
      const path = '/uploads/' + crypto.randomUUID();
      const headers = {'X-Ledger-Revision': String(current.revision)};
      for (let offset = 0, index = 0; offset < ciphertext.length; offset += vaultPartSize, index++) {
        const response = await api(path + '/' + index, {
          method: 'PUT', body: ciphertext.subarray(offset, offset + vaultPartSize),
          headers: {...headers, 'Content-Type': 'application/octet-stream'}
        });
        await check(response);
      }
      await check(await api(path, {
        method: 'POST', headers: {...headers, 'Content-Type': 'application/json'},
        body: JSON.stringify({size: ciphertext.length})
      }));
      requireKey();
      snapshot = {revision, workspace};
      void writeCachedVault(accountId, revision, ciphertext);
      return result;
    });
  }

  async function signOut() {
    lock();
    await clearCachedVault(accountId);
    await post('logout');
  }

  return {read, update, lock, signOut, accountId: () => accountId};
}
