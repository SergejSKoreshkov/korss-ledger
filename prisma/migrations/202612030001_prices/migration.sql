CREATE TABLE "PriceObservation" ("instrument" TEXT NOT NULL, "day" TEXT NOT NULL, "priceEur" DECIMAL(38,18) NOT NULL, "source" TEXT NOT NULL, PRIMARY KEY ("instrument","day"));
CREATE TABLE "PriceJob" ("instrument" TEXT PRIMARY KEY, "attemptedAt" TIMESTAMP(3) NOT NULL, "error" TEXT);
