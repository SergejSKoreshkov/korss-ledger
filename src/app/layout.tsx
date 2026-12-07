import type { Metadata } from 'next';
import {connection} from 'next/server';
import './globals.css';
export const metadata: Metadata={title:'Korss Ledger · Spending, investments and taxes',description:'Private portfolio, spending and Latvian tax workspace.'};
// Pages render per request so the proxy's CSP nonce reaches Next.js scripts.
export default async function Layout({children}:{children:React.ReactNode}){await connection();return <html lang="en"><body>{children}</body></html>;}
