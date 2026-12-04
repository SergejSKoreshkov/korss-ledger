import type {NextRequest} from 'next/server';
import {remote} from '@/lib/mcp-remote';
export const maxDuration=60;
export const POST=(req:NextRequest)=>remote(req,'rpc');
