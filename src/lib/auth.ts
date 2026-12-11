import {createHash, createPublicKey, randomBytes, verify} from 'node:crypto';
import type {NextRequest} from 'next/server';
import {db} from './db';
import {authPayload} from './vault-crypto';

export const SESSION_COOKIE = 'ledger_vault';
export const sessionSeconds = 12 * 60 * 60;
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
type Intent = 'register' | 'login';

export async function createChallenge(publicKey: string, intent: Intent) {
  const now = new Date();
  const nonce = randomBytes(32).toString('base64url');
  await db.$transaction([
    db.vaultChallenge.deleteMany({where: {expiresAt: {lte: now}}}),
    db.vaultChallenge.create({data: {nonce, publicKey, intent, expiresAt: new Date(+now + 5 * 60_000)}})
  ]);
  return nonce;
}

export async function authenticate(publicKey: string, intent: Intent, nonce: string, proof: string) {
  const now = new Date();
  try {
    const key = createPublicKey({format: 'jwk', key: {kty: 'OKP', crv: 'Ed25519', x: publicKey}});
    if (!verify(null, authPayload(intent, publicKey, nonce), key, Buffer.from(proof, 'base64url'))) return null;
  } catch {
    return null;
  }
  const used = await db.vaultChallenge.deleteMany({where: {nonce, intent, publicKey, expiresAt: {gt: now}}});
  if (!used.count) return null;
  const token = randomBytes(32).toString('base64url');
  return db.$transaction(async tx => {
    if (intent === 'register') {
      const created = await tx.vaultAccount.createMany({data: {publicKey}, skipDuplicates: true});
      if (!created.count) return 'already-registered' as const;
    } else if (!await tx.vaultAccount.findUnique({where: {publicKey}, select: {publicKey: true}})) {
      return null;
    }
    await tx.vaultSession.deleteMany({where: {expiresAt: {lte: now}}});
    await tx.vaultSession.create({data: {tokenHash: tokenHash(token), publicKey, expiresAt: new Date(+now + sessionSeconds * 1000)}});
    return token;
  });
}

function readToken(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? tokenHash(token) : null;
}

export async function accountFor(request: NextRequest) {
  const hash = readToken(request);
  if (!hash) return null;
  const session = await db.vaultSession.findUnique({where: {tokenHash: hash}});
  return session && session.lastInput.getTime()>Date.now()-16*60000 && session.expiresAt > new Date() ? session.publicKey : null;
}

export async function markInput(request:NextRequest){
  const tokenHash=readToken(request);
  if(!tokenHash)return false;
  const result=await db.vaultSession.updateMany({where:{tokenHash,publicKey:request.headers.get('X-Ledger-Account')??'',expiresAt:{gt:new Date()},lastInput:{gt:new Date(Date.now()-16*60000)}},data:{lastInput:new Date()}});
  return result.count===1;
}

export async function revokeSession(request: NextRequest) {
  const hash = readToken(request);
  if (hash) await db.vaultSession.deleteMany({where: {tokenHash: hash}});
}

export function sameOrigin(request: NextRequest) {
  const origin = request.headers.get('origin');
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  if (origin && new URL(origin).host === host) return true;
  return false;
}
