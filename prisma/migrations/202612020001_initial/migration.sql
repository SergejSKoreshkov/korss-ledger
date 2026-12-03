-- CreateTable
CREATE TABLE "ImportBatch" (
    "id" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'main',
    "format" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'preview',
    "rowCount" INTEGER NOT NULL,
    "raw" BYTEA NOT NULL,
    "preview" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "committedAt" TIMESTAMP(3),

    CONSTRAINT "ImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RawRow" (
    "id" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "line" INTEGER NOT NULL,
    "data" JSONB NOT NULL,

    CONSTRAINT "RawRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Review" (
    "eventId" TEXT NOT NULL,
    "kind" TEXT,
    "basisEur" DECIMAL(38,18),
    "receivedAt" TEXT,
    "treatment" TEXT,
    "note" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Review_pkey" PRIMARY KEY ("eventId")
);

-- CreateTable
CREATE TABLE "CategoryRule" (
    "id" TEXT NOT NULL,
    "contains" TEXT NOT NULL,
    "category" TEXT NOT NULL,

    CONSTRAINT "CategoryRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExpenseCategory" (
    "eventId" TEXT NOT NULL,
    "category" TEXT NOT NULL,

    CONSTRAINT "ExpenseCategory_pkey" PRIMARY KEY ("eventId")
);

-- CreateTable
CREATE TABLE "AccountSetting" (
    "account" TEXT NOT NULL,
    "regime" TEXT NOT NULL DEFAULT 'ordinary',
    "effectiveOn" TEXT,
    "evidence" TEXT,
    "openingContributionEur" DECIMAL(38,18),

    CONSTRAINT "AccountSetting_pkey" PRIMARY KEY ("account")
);

-- CreateTable
CREATE TABLE "AssetSetting" (
    "key" TEXT NOT NULL,
    "name" TEXT,
    "provider" TEXT NOT NULL DEFAULT 'manual',
    "providerId" TEXT,
    "manualPrice" DECIMAL(38,18),
    "priceDate" TEXT,

    CONSTRAINT "AssetSetting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "Quote" (
    "assetKey" TEXT NOT NULL,
    "priceEur" DECIMAL(38,18) NOT NULL,
    "provider" TEXT NOT NULL,
    "asOf" TIMESTAMP(3) NOT NULL,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Quote_pkey" PRIMARY KEY ("assetKey")
);

-- CreateTable
CREATE TABLE "FxRate" (
    "date" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "unitsPerEur" DECIMAL(38,18) NOT NULL,
    "source" TEXT NOT NULL,
    "verified" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "FxRate_pkey" PRIMARY KEY ("date","currency")
);

-- CreateTable
CREATE TABLE "AppSetting" (
    "id" TEXT NOT NULL DEFAULT 'main',
    "personalCode" TEXT NOT NULL DEFAULT '',
    "name" TEXT NOT NULL DEFAULT '',
    "email" TEXT NOT NULL DEFAULT '',
    "phone" TEXT NOT NULL DEFAULT '',
    "costMethod" TEXT NOT NULL DEFAULT 'FIFO',
    "costMethodSince" INTEGER NOT NULL DEFAULT 2020,

    CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "detail" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ManualEntry" (
    "id" TEXT NOT NULL,
    "event" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ManualEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ImportBatch_sha256_scope_key" ON "ImportBatch"("sha256", "scope");

-- CreateIndex
CREATE UNIQUE INDEX "RawRow_fingerprint_key" ON "RawRow"("fingerprint");

-- CreateIndex
CREATE UNIQUE INDEX "CategoryRule_contains_key" ON "CategoryRule"("contains");

-- AddForeignKey
ALTER TABLE "RawRow" ADD CONSTRAINT "RawRow_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

