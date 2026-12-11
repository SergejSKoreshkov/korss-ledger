CREATE TABLE "VaultBlock" (
  "publicKey" TEXT NOT NULL REFERENCES "VaultAccount"("publicKey") ON DELETE CASCADE,
  "id" TEXT NOT NULL,
  "ciphertext" BYTEA NOT NULL,
  "revision" INTEGER NOT NULL,
  PRIMARY KEY ("publicKey", "id")
);
CREATE INDEX "VaultBlock_owner_revision" ON "VaultBlock"("publicKey","revision");
ALTER TABLE "VaultSession" ADD COLUMN "lastInput" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "VaultBlock" ADD COLUMN "stagedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP;
