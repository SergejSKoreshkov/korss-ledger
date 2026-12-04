import {ArrowRight} from 'lucide-react';
import type {TransferRoute} from '@/lib/transfer-routes';

export function TransactionAccount({route,account,label}:{route?:TransferRoute;account:string;label:(id:string)=>string}){
  if(!route)return <span>{label(account)}</span>;
  return <span className="transfer-accounts">
    <span><span className="sr-only">From </span>{route.from?label(route.from):'Unknown source'}</span>
    <ArrowRight size={14} aria-hidden="true"/>
    <span><span className="sr-only">To </span>{route.to?label(route.to):'Unknown destination'}</span>
  </span>;
}
