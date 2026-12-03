import type {NextRequest} from 'next/server';
import {remote} from '@/lib/mcp-remote';
type Context={params:Promise<{op:string}>};
export async function POST(req:NextRequest,{params}:Context){return remote(req,(await params).op);}
export const GET=POST;
