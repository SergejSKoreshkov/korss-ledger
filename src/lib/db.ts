import {PrismaClient} from '@prisma/client';

const globalDb = globalThis as unknown as {db?: PrismaClient};
const pooledUrl = process.env.DATABASE_URL_POOLED;
export const db = globalDb.db ?? new PrismaClient(pooledUrl ? {datasourceUrl: pooledUrl} : undefined);
if (process.env.NODE_ENV !== 'production') globalDb.db = db;
