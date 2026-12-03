import { createHmac, timingSafeEqual, scryptSync } from 'node:crypto';
import type { NextRequest } from 'next/server';
export const SESSION_COOKIE='ledger_session';
function secret(){const value=process.env.SESSION_SECRET;if(!value||value.length<32)throw new Error('Set SESSION_SECRET to at least 32 random characters.');return value;}
export function signIn(password:string) {
 const expected=process.env.APP_PASSWORD;if(!expected||expected.length<12)throw new Error('Set APP_PASSWORD to at least 12 characters.');
 const salt=secret();if(!timingSafeEqual(scryptSync(password,salt,32),scryptSync(expected,salt,32)))return null;
 const payload=Buffer.from(JSON.stringify({expires:Date.now()+1000*60*60*12})).toString('base64url');
 return `${payload}.${createHmac('sha256',salt).update(payload).digest('base64url')}`;
}
export function authorized(token?:string) {
 if(!token)return false;try {const [payload,signature]=token.split('.');const expected=createHmac('sha256',secret()).update(payload).digest('base64url');
 if(!signature||signature.length!==expected.length||!timingSafeEqual(Buffer.from(signature),Buffer.from(expected)))return false;
 return JSON.parse(Buffer.from(payload,'base64url').toString()).expires>Date.now();}catch{return false;}
}
export function requireAuth(request:NextRequest) {if(!authorized(request.cookies.get(SESSION_COOKIE)?.value))throw new Error('UNAUTHORIZED');}
export function sameOrigin(request:NextRequest) {
 const origin=request.headers.get('origin');const host=request.headers.get('x-forwarded-host')||request.headers.get('host');
 if(!origin||new URL(origin).host!==host)throw new Error('Invalid request origin.');
}
const attempts=new Map<string,{count:number;until:number}>();
export function allowLogin(key:string) {
 const now=Date.now();const previous=attempts.get(key);if(!previous||previous.until<now){attempts.set(key,{count:1,until:now+15*60*1000});return true;}
 previous.count++;return previous.count<=15;
}
