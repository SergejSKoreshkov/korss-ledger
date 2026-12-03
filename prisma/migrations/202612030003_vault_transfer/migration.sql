CREATE TABLE "VaultUploadPart" (
    "publicKey" TEXT NOT NULL REFERENCES "VaultAccount"("publicKey") ON DELETE CASCADE ON UPDATE CASCADE,
    "uploadId" TEXT NOT NULL,
    "part" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "ciphertext" BYTEA NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    PRIMARY KEY ("publicKey", "uploadId", "part")
);

CREATE INDEX "VaultUploadPart_expiresAt_idx" ON "VaultUploadPart"("expiresAt");
