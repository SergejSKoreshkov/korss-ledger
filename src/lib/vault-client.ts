import {authPayload, encodeKey, openVault, sealVault, unlockKey, type VaultKey} from './vault-crypto';
import {hash} from './parser';
import {packBlocks,unpackBlocks} from './vault-blocks';
import {emptyWorkspace,markSavedSnapshot, type VaultWorkspace} from './vault-workspace';
import {cloneWorkspace,hydrateWorkspace,persistWorkspace} from './vault-format';
import {vaultPartSize, vaultSizeLimit} from './vault-transfer';
import {clearCachedVault, readCachedVault, writeCachedVault} from './vault-cache';

type Snapshot = {revision: number; workspace: VaultWorkspace;refs:Awaited<ReturnType<typeof unpackBlocks>>['refs']};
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
    const {payload,refs}=await unpackBlocks(workspace,key,async id=>{
      const cacheKey=accountId+':'+id;
      const cached=await readCachedVault(cacheKey,0);
      if(cached&&hash(new Uint8Array(cached))===id)return cached;
      const response=await api('/blocks/'+id);
      await check(response);
      const bytes=await response.arrayBuffer();
      void writeCachedVault(cacheKey,0,new Uint8Array(bytes));
      return bytes;
    });
    requireKey();
    snapshot = {workspace:markSavedSnapshot(hydrateWorkspace(payload)), revision,refs};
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
      const workspace = cloneWorkspace(current.workspace);
      const result = await operation(workspace);
      const key = requireKey();
      const revision = current.revision + 1;
      const {manifest,refs}=await packBlocks(persistWorkspace(workspace),key,revision,current.refs,async(id,body)=>{
        await check(await api('/blocks/'+id,{method:'PUT',body,headers:{'X-Ledger-Revision':String(current.revision),'Content-Type':'application/octet-stream'}}));
      });
      const ciphertext = await sealVault(key, revision, manifest);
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
        body: JSON.stringify({size: ciphertext.length,blocks:[...refs.values()].map(ref=>ref.id)})
      }));
      requireKey();
      snapshot = {revision, workspace:markSavedSnapshot(workspace),refs};
      void writeCachedVault(accountId, revision, ciphertext);
      return result;
    });
  }

  async function signOut() {
    lock();
    await clearCachedVault(accountId);
    await post('logout');
  }

  return {read, update, lock, signOut, revision:()=>snapshot?.revision, signal:controller.signal, accountId: () => accountId};
}
