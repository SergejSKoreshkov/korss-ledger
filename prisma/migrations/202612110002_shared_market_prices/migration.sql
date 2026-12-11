CREATE TABLE "SharedMarketSeries" (
    "provider" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "requestedFrom" TEXT NOT NULL,
    "fetchedFrom" TEXT,
    "historyAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3),
    "nextRun" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMP(3),
    "failures" INTEGER NOT NULL DEFAULT 0,
    "points" JSONB NOT NULL DEFAULT '[]',
    CONSTRAINT "SharedMarketSeries_pkey" PRIMARY KEY ("provider","symbol","currency")
);

CREATE INDEX "SharedMarketSeries_nextRun_idx" ON "SharedMarketSeries"("nextRun");
