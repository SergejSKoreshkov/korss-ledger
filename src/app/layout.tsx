import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata={title:'Korss Ledger · Your money, accounted for',description:'Private portfolio, spending and Latvian tax workspace.'};
export default function Layout({children}:{children:React.ReactNode}){return <html lang="en"><body>{children}</body></html>;}
