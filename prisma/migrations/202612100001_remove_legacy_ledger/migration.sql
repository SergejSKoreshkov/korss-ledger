-- The encrypted vault succeeded the retired single-user ledger.
-- This migration removes the obsolete plaintext data without touching encrypted vaults.
DROP TABLE "RawRow";
DROP TABLE "ImportBatch";
DROP TABLE "Review";
DROP TABLE "CategoryRule";
DROP TABLE "ExpenseCategory";
DROP TABLE "AccountSetting";
DROP TABLE "AssetSetting";
DROP TABLE "Quote";
DROP TABLE "FxRate";
DROP TABLE "AppSetting";
DROP TABLE "AuditLog";
DROP TABLE "ManualEntry";
DROP TABLE "RowIdentity";
DROP TABLE "PriceObservation";
DROP TABLE "PriceJob";
CREATE INDEX "McpJob_expires_idx" ON "McpJob"("expires");
