import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { authorized,SESSION_COOKIE } from '@/lib/auth';
import Workspace from '@/components/workspace';
export const dynamic='force-dynamic';
export default async function Page(){const jar=await cookies();if(!authorized(jar.get(SESSION_COOKIE)?.value))redirect('/login');return <Workspace/>;}
