import {readFile} from 'node:fs/promises';
import {db} from '../src/lib/db';
import {readLegacyWorkspace} from '../src/lib/legacy-workspace';
import {sealVault, unlockKey} from '../src/lib/vault-crypto';
import {vaultSizeLimit} from '../src/lib/vault-transfer';

async function main() {
  const keyFile = process.argv[2];
  if (!keyFile) throw Error('Provide the path to the saved private key for the new, empty Ledger account.');
  const {publicKey, encryptionKey} = await unlockKey(await readFile(keyFile, 'utf8'));
  const account = await db.vaultAccount.findUnique({where: {publicKey}, select: {revision: true}});
  if (!account || account.revision !== 0) throw Error('Register this key first and use an empty account.');
  const workspace = await readLegacyWorkspace();
  const ciphertext = await sealVault({publicKey, encryptionKey}, 1, workspace);
  if (ciphertext.length > vaultSizeLimit) throw Error('The encrypted workspace exceeds 64 MiB.');
  const result = await db.vaultAccount.updateMany({where: {publicKey, revision: 0}, data: {ciphertext, revision: 1}});
  if (!result.count) throw Error('The destination workspace changed during migration.');
  console.log('The encrypted copy is ready. Sign in with the saved key and verify the imported workspace.');
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Migration failed.');
  process.exitCode = 1;
}).finally(() => db.$disconnect());
