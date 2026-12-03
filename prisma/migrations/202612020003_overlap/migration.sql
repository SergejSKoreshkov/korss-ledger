DROP INDEX "ImportBatch_sha256_scope_key";
CREATE UNIQUE INDEX "ImportBatch_sha256_scope_format_key" ON "ImportBatch"("sha256","scope","format");
ALTER TABLE "RawRow" ADD COLUMN "overlapKey" TEXT;
CREATE UNIQUE INDEX "RawRow_overlapKey_key" ON "RawRow"("overlapKey");
CREATE TABLE "RowIdentity" ("key" TEXT PRIMARY KEY, "fingerprint" TEXT NOT NULL UNIQUE);
