import {D} from './money';
import type {Event} from './types';

export type TransferRoute={from:string|null;to:string|null};

export function transactionTransferRoutes(events:Event[]):Partial<Record<string,TransferRoute>> {
  const routes:Partial<Record<string,TransferRoute>>={};
  for(const event of events){
    const transfersAsset=event.kind==='TRANSFER_IN'||event.kind==='TRANSFER_OUT';
    const transfersCash=event.kind==='INTERNAL'&&(event.rawKind.startsWith('bank-')||event.rawKind==='manual'||event.rawKind==='viban_card_top_up');
    if(!event.transfer&&!transfersAsset&&!transfersCash)continue;
    const movement=event.legs[0];
    const isOutgoing=event.kind==='TRANSFER_OUT'||event.kind!=='TRANSFER_IN'&&movement&&D(movement.quantity).lt(0);
    const peer=event.transfer?.account??null;
    routes[event.id]=isOutgoing?{from:event.account,to:peer}:{from:peer,to:event.account};
  }
  return routes;
}
