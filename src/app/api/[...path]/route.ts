import {customViewAiInput,suggestCustomView} from '@/lib/custom-views-ai';
import {NextRequest, NextResponse} from 'next/server';
import {z} from 'zod';
import {refreshSharedMarkets,sharedMarket} from '@/lib/shared-market';
import {marketRequest} from '@/lib/market-feeds';
import {fetchMarketIdentities} from '@/lib/market-provider';
import {categoryAiRequest,openAiApiKey,OpenAiKeyRejected,requestCategorySuggestions} from '@/lib/category-ai';
import {statementAiInput,suggestStatementProfile} from '@/lib/statement-profile-ai';
import {taxAiRequest,suggestTaxReviews} from '@/lib/tax-review-ai';
import {transferAiInput,suggestTransferGroups} from '@/lib/transfer-review-ai';
import {takeCategoryAiQuota} from '@/lib/category-ai-quota';
import {accountFor, markInput, authenticate, createChallenge, revokeSession, sameOrigin, SESSION_COOKIE, sessionSeconds} from '@/lib/auth';
import {db} from '@/lib/db';
import {stageBlock,commitVaultParts, readVaultPart, stageVaultPart, vaultInfo} from '@/lib/vault-storage';
import {vaultPartCount, vaultPartSize, vaultSizeLimit} from '@/lib/vault-transfer';
import {decodeKey, encodeKey} from '@/lib/vault-crypto';
import {clientAddress, takeRateLimits} from '@/lib/rate-limit';
import {timingSafeEqual,createHash} from 'node:crypto';

export const runtime = 'nodejs';
export const maxDuration = 60;
const revisionNumber = z.string().regex(/^(0|[1-9][0-9]{0,9})$/).transform(Number).pipe(z.number().max(2147483647));
const partNumber = z.string().regex(/^\d{1,2}$/).transform(Number).pipe(z.number().max(vaultPartCount - 1));
const finishUpload = z.object({size: z.number().int().min(29).max(vaultSizeLimit),blocks:z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(8192).optional()}).strict();
const noStore = {'Cache-Control': 'no-store'};
const publicId = z.string().regex(/^[A-Za-z0-9_-]{43}$/).refine(value => encodeKey(decodeKey(value)) === value);
const challenge = z.object({publicKey: publicId, intent: z.enum(['register', 'login']), invite: z.string().max(200).optional()}).strict();
const proof = z.object({publicKey: publicId, intent: z.enum(['register', 'login']), nonce: publicId, proof: z.string().regex(/^[A-Za-z0-9_-]{86}$/)}).strict();
const json = (body: unknown, status = 200) => NextResponse.json(body, {status, headers: noStore});
const tooMany = () => json({error: 'Too many requests. Wait a minute and try again.'}, 429);
const inviteCode = () => process.env.REGISTRATION_CODE?.trim() || '';
function inviteMatches(value: string | undefined) {
  const expected = Buffer.from(inviteCode());
  const given = Buffer.from(value?.trim() ?? '');
  return expected.length === given.length && timingSafeEqual(expected, given);
}

async function readCiphertext(request: NextRequest, limit=vaultPartSize) {
  if (Number(request.headers.get('content-length')) > limit || !request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(part.value);
    }
    return new Uint8Array(Buffer.concat(chunks, size));
  } finally {
    reader.releaseLock();
  }
}

async function handle(request: NextRequest, context: {params: Promise<{path: string[]}>}) {
  const path = (await context.params).path.join('/');
  try {
    if (request.method !== 'GET' && !sameOrigin(request)) return json({error: 'Invalid request origin.'}, 403);
    if(path==='cron/market-prices'&&request.method==='GET'){
      const secret=process.env.CRON_SECRET;
      if(!secret)return json({error:'Market refresh is not configured.'},503);
      const expected=Buffer.from('Bearer '+secret);
      const provided=Buffer.from(request.headers.get('authorization')??'');
      if(expected.length!==provided.length||!timingSafeEqual(expected,provided))return json({error:'Unauthorized.'},401);
      return json(await refreshSharedMarkets());
    }
    if (path === 'auth/config' && request.method === 'GET') return json({inviteRequired: !!inviteCode()});
    if (path === 'auth/challenge' && request.method === 'POST') {
      const input = challenge.parse(await request.json());
      const ip = clientAddress(request);
      if (!await takeRateLimits([{key: 'challenge-ip:' + ip, max: 30, seconds: 60}, {key: 'challenge-key:' + input.publicKey, max: 10, seconds: 60},
        ...(input.intent === 'register' ? [{key: 'register-ip:' + ip, max: 10, seconds: 3600}] : [])])) return tooMany();
      if (input.intent === 'register' && inviteCode() && !inviteMatches(input.invite)) return json({error: 'Enter the invite code for this Korss Ledger deployment.'}, 403);
      return json({nonce: await createChallenge(input.publicKey, input.intent)});
    }
    if (path === 'auth/verify' && request.method === 'POST') {
      const input = proof.parse(await request.json());
      if (!await takeRateLimits([{key: 'verify-ip:' + clientAddress(request), max: 30, seconds: 60}])) return tooMany();
      const token = await authenticate(input.publicKey, input.intent, input.nonce, input.proof);
      if (!token) return json({error: 'Private key sign-in failed. Check your key or try again.'}, 401);
      if (token === 'already-registered') return json({error: 'This key is registered. Use it to sign in.'}, 409);
      const response = json({ok: true});
      response.cookies.set(SESSION_COOKIE, token, {
        httpOnly: true, secure: request.nextUrl.protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https',
        sameSite: 'strict', path: '/', maxAge: sessionSeconds
      });
      return response;
    }
    if(path==='auth/activity'&&request.method==='POST')return await markInput(request)?json({ok:true}):json({error:'Unlock your workspace.'},401);
    if (path === 'auth/logout' && request.method === 'POST') {
      await revokeSession(request);
      const response = json({ok: true});
      response.cookies.delete(SESSION_COOKIE);
      return response;
    }
    if(path==='market/identities'&&request.method==='POST'){
      const owner=await accountFor(request);
      if(!owner||request.headers.get('X-Ledger-Account')!==owner)return json({error:'Sign in to continue.'},401);
      if(!await takeRateLimits([{key:'service:'+owner,max:120,seconds:60}]))return tooMany();
      const bytes=await readCiphertext(request,8192);
      if(!bytes)return json({error:'Invalid instrument request.'},400);
      const inputs=z.array(marketRequest).min(1).max(12).parse(JSON.parse(new TextDecoder().decode(bytes)));
      return json(await fetchMarketIdentities(inputs));
    }
    if(path==='market/prices'&&request.method==='POST'){
      const owner=await accountFor(request);
      if(!owner||request.headers.get('X-Ledger-Account')!==owner)return json({error:'Sign in to continue.'},401);
      if(!await takeRateLimits([{key:'service:'+owner,max:120,seconds:60}]))return tooMany();
      const bytes=await readCiphertext(request,4096);
      if(!bytes)return json({error:'Invalid price request.'},400);
      const inputs=z.array(marketRequest).min(1).max(4).parse(JSON.parse(new TextDecoder().decode(bytes)));
      const enroll=request.headers.get('X-Ledger-Background-Prices')==='1';
      const allowEnrollment=()=>takeRateLimits([
        {key:'market-enroll:'+owner,max:60,seconds:86400},
        {key:'market-enroll-global',max:240,seconds:86400}
      ]);
      return json(await Promise.all(inputs.map(async input=>{
        try{return await sharedMarket(input,enroll,allowEnrollment);}
        catch{return {points:[],unavailable:true};}
      })));
    }
    if((path==='categories/ai'||path==='statements/ai'||path==='reviews/ai'||path==='transfers/ai'||path==='views/ai')&&request.method==='POST'){
      const owner=await accountFor(request);
      if(!owner||request.headers.get('X-Ledger-Account')!==owner)return json({error:'Sign in to continue.'},401);
      if(!await takeRateLimits([{key:'service:'+owner,max:120,seconds:60}]))return tooMany();
      const credential=request.headers.get('Authorization');
      const personal=credential===null?null:openAiApiKey.safeParse(/^Bearer (.+)$/i.exec(credential)?.[1]);
      if(personal&&!personal.success)return json({error:'Enter a valid OpenAI API key.'},400);
      const key=personal?.data??process.env.OPENAI_API_KEY;
      if(!key)return json({error:'Add an OpenAI API key in Categories and rules to use cloud AI.'},503);
      const bytes=await readCiphertext(request,8192);
      if(!bytes)return json({error:'Invalid category request.'},400);
      const payload:unknown=JSON.parse(new TextDecoder().decode(bytes));
      const ai=path==='statements/ai'?{input:statementAiInput.parse(payload),kind:'statement' as const}:
        path==='transfers/ai'?{input:transferAiInput.parse(payload),kind:'transfer' as const}:
        path==='reviews/ai'?{input:taxAiRequest.parse(payload),kind:'tax' as const}:
        path==='views/ai'?{input:customViewAiInput.parse(payload),kind:'view' as const}:
        {input:categoryAiRequest.parse(payload),kind:'category' as const};
      if(!await takeCategoryAiQuota(owner,!!personal))return json({error:'The daily AI matching limit has been reached. Local category matching is available.'},429);
      try{
        const model=process.env.OPENAI_CATEGORY_MODEL||'gpt-4.1-mini';
        if(ai.kind==='statement')return json(await suggestStatementProfile(ai.input,key,model));
        if(ai.kind==='tax')return json(await suggestTaxReviews(ai.input,key,model));
        if(ai.kind==='transfer')return json(await suggestTransferGroups(ai.input,key,model));
        if(ai.kind==='view')return json(await suggestCustomView(ai.input,key,model));
        return json(await requestCategorySuggestions(ai.input,key,model));
      }catch(error){
        if(error instanceof OpenAiKeyRejected&&personal)return json({error:'OpenAI rejected your API key. Replace it in Categories and rules.'},422);
        return json({error:ai.kind==='statement'?'Cloud AI could not suggest mappings. You can map the columns manually.':
          ai.kind==='tax'?'Cloud AI did not return tax review suggestions. Your reviews are still available.':
          ai.kind==='transfer'?'Cloud AI did not return transfer suggestions. Transfer groups are still available.':
          ai.kind==='view'?'Cloud AI could not suggest custom groups. Manual grouping is available.':
          'Cloud AI did not return category matches. Local category matching is available.'},502);
      }
    }
    const [resource, item, id, index, extra] = path.split('/');
    if (resource !== 'vault') return json({error: 'Not found.'}, 404);
    const publicKey = await accountFor(request);
    if (!publicKey || request.headers.get('X-Ledger-Account') !== publicKey) return json({error: 'Sign in to continue.'}, 401);
    const conflict = () => json({error: 'The workspace changed or the transfer was incomplete. Refresh and retry.'}, 409);
    if (request.method === 'GET' && !item) {
      const current = await vaultInfo(publicKey);
      if (!current) return json({error: 'Sign in to continue.'}, 401);
      if (request.headers.get('If-None-Match') === '"' + current.revision + '"') return new NextResponse(null, {status: 304, headers: noStore});
      return json(current);
    }
    if (request.method === 'GET' && item === 'parts' && id && index && !extra) {
      const ciphertext = await readVaultPart(publicKey, revisionNumber.parse(id), partNumber.parse(index));
      if (!ciphertext?.length) return conflict();
      return new NextResponse(new Uint8Array(ciphertext), {
        headers: {...noStore, 'Content-Type': 'application/octet-stream'}
      });
    }
    if(item==='blocks'&&id&&/^[a-f0-9]{64}$/.test(id)&&!index){
      if(request.method==='GET'){
        const block=await db.vaultBlock.findUnique({where:{publicKey_id:{publicKey,id}},select:{ciphertext:true}});
        return block?new NextResponse(new Uint8Array(block.ciphertext),{headers:{...noStore,'Content-Type':'application/octet-stream'}}):conflict();
      }
      if(request.method==='PUT'){
        const revision=revisionNumber.parse(request.headers.get('X-Ledger-Revision'));
        if(!await takeRateLimits([{key:'upload:'+publicKey,max:600,seconds:3600}]))return tooMany();
        const bytes=await readCiphertext(request);
        if(!bytes||bytes.length<29||createHash('sha256').update(bytes).digest('hex')!==id)return json({error:'Invalid encrypted block.'},400);
        return await stageBlock(publicKey,id,revision,bytes)?json({ok:true}):conflict();
      }
    }
    if (item === 'uploads' && id && !extra) {
      const uploadId = z.uuid().parse(id);
      const revision = revisionNumber.pipe(z.number().max(2147483646)).parse(request.headers.get('X-Ledger-Revision'));
      if (request.method === 'PUT' && index) {
        const part = partNumber.parse(index);
        if (!await takeRateLimits([{key: 'upload:' + publicKey, max: 600, seconds: 3600}])) return tooMany();
        if (request.headers.get('content-type') !== 'application/octet-stream') return json({error: 'Expected encrypted workspace bytes.'}, 415);
        const ciphertext = await readCiphertext(request);
        if (!ciphertext) return json({error: 'An encrypted part exceeds the transfer limit.'}, 413);
        if (!ciphertext.length) return json({error: 'Encrypted part is empty.'}, 400);
        return await stageVaultPart(publicKey, uploadId, part, revision, ciphertext) ? json({ok: true}) : conflict();
      }
      if (request.method === 'POST' && !index) {
        const {size,blocks} = finishUpload.parse(await request.json());
        return await commitVaultParts(publicKey, uploadId, revision, size,blocks) ? json({ok: true}) : conflict();
      }
    }
    return json({error: 'Not found.'}, 404);
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError) return json({error: 'Invalid request.'}, 400);
    return json({error: 'Korss Ledger could not complete the request.'}, 500);
  }
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
