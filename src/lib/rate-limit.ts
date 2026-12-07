import type {NextRequest} from 'next/server';
import {db} from './db';

export type Limit = {key: string; max: number; seconds: number};

// Fixed windows in PostgreSQL keep abuse limits working across serverless instances without another service.
export async function takeRateLimits(limits: Limit[]) {
  const now = Date.now();
  for (const {key, max, seconds} of limits) {
    const window = new Date(Math.floor(now / (seconds * 1000)) * seconds * 1000);
    const [row] = await db.$queryRaw<{count: number}[]>`
      INSERT INTO "RateLimit" ("key","window","count") VALUES (${key},${window},1)
      ON CONFLICT ("key") DO UPDATE
      SET "window"=EXCLUDED."window",
          "count"=CASE WHEN "RateLimit"."window"=EXCLUDED."window" THEN "RateLimit"."count"+1 ELSE 1 END
      RETURNING "count"
    `;
    if (row.count > max) return false;
  }
  if (Math.random() < 0.01) await db.rateLimit.deleteMany({where: {window: {lt: new Date(now - 86_400_000)}}});
  return true;
}

export function clientAddress(request: NextRequest) {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return (forwarded || request.headers.get('x-real-ip') || 'unknown').slice(0, 64);
}
