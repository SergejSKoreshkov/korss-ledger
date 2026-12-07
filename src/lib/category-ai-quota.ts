import {db} from './db';

class QuotaExceeded extends Error {}

export async function takeCategoryAiQuota(owner:string,personal:boolean) {
 const day=new Date().toISOString().slice(0,10);
 const limits=personal?[['personal:'+owner,120] as const]:[['shared',100],['account:'+owner,8]] as const;
 try{
  await db.$transaction(async tx=>{
   for(const [key,limit] of limits){
    const updated=await tx.$executeRaw`
     INSERT INTO "CategoryAiQuota" ("key","day","count") VALUES (${key},${day},1)
     ON CONFLICT ("key") DO UPDATE
     SET "day"=EXCLUDED."day", "count"=CASE WHEN "CategoryAiQuota"."day"=EXCLUDED."day" THEN "CategoryAiQuota"."count"+1 ELSE 1 END
     WHERE "CategoryAiQuota"."day"<>EXCLUDED."day" OR "CategoryAiQuota"."count"<${limit}
    `;
    if(!updated)throw new QuotaExceeded();
   }
  });
  return true;
 }catch(error){
  if(error instanceof QuotaExceeded)return false;
  throw error;
 }
}
