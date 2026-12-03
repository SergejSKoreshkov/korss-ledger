CREATE TABLE "VaultAccount" (
    "publicKey" TEXT PRIMARY KEY,
    "ciphertext" BYTEA,
    "revision" INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE "VaultChallenge" (
    "nonce" TEXT PRIMARY KEY,
    "publicKey" TEXT NOT NULL,
    "intent" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "VaultChallenge_expiresAt_idx" ON "VaultChallenge"("expiresAt");

CREATE TABLE "VaultSession" (
    "tokenHash" TEXT PRIMARY KEY,
    "publicKey" TEXT NOT NULL REFERENCES "VaultAccount"("publicKey") ON DELETE CASCADE ON UPDATE CASCADE,
    "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "VaultSession_expiresAt_idx" ON "VaultSession"("expiresAt");
