import {db} from './db';
import {vaultPartCount, vaultPartSize,vaultSizeLimit} from './vault-transfer';

export async function vaultInfo(publicKey: string) {
  const [snapshot] = await db.$queryRaw<{revision: number; size: number}[]>`
    SELECT "revision", COALESCE(octet_length("ciphertext"), 0) AS size
    FROM "VaultAccount" WHERE "publicKey" = ${publicKey}
  `;
  return snapshot;
}

export async function readVaultPart(publicKey: string, revision: number, part: number) {
  const start = part * vaultPartSize + 1;
  const [result] = await db.$queryRaw<{bytes: Uint8Array | null}[]>`
    SELECT substring("ciphertext", ${start}::int, ${vaultPartSize}::int) AS bytes
    FROM "VaultAccount" WHERE "publicKey" = ${publicKey} AND "revision" = ${revision}
  `;
  return result?.bytes;
}

export async function stageVaultPart(publicKey: string, uploadId: string, part: number, revision: number, ciphertext: Uint8Array<ArrayBuffer>) {
  const now = new Date();
  const expiresAt = new Date(+now + 30 * 60_000);
  if (part === 0) await db.vaultUploadPart.deleteMany({where: {expiresAt: {lte: now}}});
  return db.$transaction(async tx => {
    // Serialize staging and commits for this account, including simultaneous browser sessions.
    const [account] = await tx.$queryRaw<{revision: number}[]>`
      SELECT "revision" FROM "VaultAccount" WHERE "publicKey" = ${publicKey} FOR UPDATE
    `;
    if (account?.revision !== revision) return false;
    // Unfinished uploads may hold at most two full workspaces of staged bytes per account.
    const staged = await tx.vaultUploadPart.count({where: {publicKey, expiresAt: {gt: now}, NOT: {uploadId, part}}});
    if (staged >= vaultPartCount * 2) return false;
    const data = {revision, ciphertext, expiresAt};
    await tx.vaultUploadPart.upsert({
      where: {publicKey_uploadId_part: {publicKey, uploadId, part}},
      create: {publicKey, uploadId, part, ...data},
      update: data
    });
    return true;
  });
}

export async function commitVaultParts(publicKey: string, uploadId: string, revision: number, size: number, blocks:string[] = []) {
  const count = Math.ceil(size / vaultPartSize);
  return db.$transaction(async tx => {
    const [account] = await tx.$queryRaw<{revision: number}[]>`
      SELECT "revision" FROM "VaultAccount" WHERE "publicKey" = ${publicKey} FOR UPDATE
    `;
    if (account?.revision !== revision) return false;
    if(blocks.length){
      const ids=[...new Set(blocks)];
      const [stored]=await tx.$queryRaw<{count:bigint;bytes:bigint}[]>`SELECT count(*) AS count,sum(octet_length("ciphertext")) AS bytes FROM "VaultBlock" WHERE "publicKey"=${publicKey} AND id=ANY(${ids}::text[])`;
      if(Number(stored.count)!==ids.length||Number(stored.bytes)+size>vaultSizeLimit)return false;
    }
    const updated = await tx.$executeRaw`
      UPDATE "VaultAccount" AS account
      SET "ciphertext" = uploaded.bytes, "revision" = account."revision" + 1
      FROM (
        SELECT string_agg("ciphertext", ''::bytea ORDER BY "part") AS bytes
        FROM "VaultUploadPart"
        WHERE "publicKey" = ${publicKey} AND "uploadId" = ${uploadId} AND "revision" = ${revision}
          AND "expiresAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AND "part" < ${count}
          AND octet_length("ciphertext") = LEAST(${vaultPartSize}, ${size} - "part" * ${vaultPartSize})
        HAVING count(*) = ${count}
      ) AS uploaded
      WHERE account."publicKey" = ${publicKey}
    `;
    if (!updated) return false;
    if(blocks.length)await tx.vaultBlock.updateMany({where:{publicKey,stagedAt:{not:null},id:{in:blocks}},data:{stagedAt:null}});
    await tx.vaultBlock.deleteMany({where:{publicKey,...(blocks.length?{id:{notIn:blocks}}:{})}});
    await tx.vaultUploadPart.deleteMany({where: {publicKey, revision: {lte: revision}}});
    return true;
  }, {timeout: 30_000});
}

// New blocks are staged for the next revision. The manifest commit atomically
// retains its referenced blocks and removes obsolete or abandoned staged data.
export async function stageBlock(publicKey:string,id:string,revision:number,bytes:Uint8Array<ArrayBuffer>){
 return db.$transaction(async tx=>{
  const [account]=await tx.$queryRaw<{revision:number}[]>`SELECT "revision" FROM "VaultAccount" WHERE "publicKey"=${publicKey} FOR UPDATE`;
  if(account?.revision!==revision)return false;
  await tx.vaultBlock.deleteMany({where:{publicKey,stagedAt:{lt:new Date(Date.now()-3600000)}}});
  const [usage]=await tx.$queryRaw<{size:bigint}[]>`SELECT COALESCE(sum(octet_length("ciphertext")),0)::bigint AS size FROM "VaultBlock" WHERE "publicKey"=${publicKey} AND id<>${id}`;
  if(Number(usage.size)+bytes.length>2*vaultSizeLimit)return false;
  await tx.vaultBlock.createMany({data:[{publicKey,id,ciphertext:bytes,revision:revision+1}],skipDuplicates:true});
  return true;
 });
}
