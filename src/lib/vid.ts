import { D } from './money';
import type { TaxReport } from './engine';
// DOKDKV6_XML_C. EDS recalculates derived fields; never export document IDs or signatures.
const escape = (s:string) => s.replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[c]!));
export function exportDk(report:TaxReport,person:{personalCode:string;name:string;email:string;phone:string},quarter:number|null) {
 if(!/^\d{11}$/.test(person.personalCode)||!person.name||!person.email||!person.phone)throw new Error('Complete taxpayer identification and contact details in Settings.');
 const lines=report.lines.filter(l=>quarter===null||Math.ceil(Number(l.date.slice(5,7))/3)===quarter);
 if(!lines.length)throw new Error('No disposals in the selected period.');
 if(lines.some(l=>l.warnings.length||l.proceeds===null||l.cost===null))throw new Error('Resolve receipt dates, acquisition costs and exchange rates before exporting DK.');
 if(quarter===null&&report.quarters.some(q=>q.quarterlyRequired))throw new Error('Quarterly filing is required. Export individual quarters; use the annual workings for GD reconciliation.');
 const section=(type:'stock'|'crypto',tag:string)=>{
  const rows=lines.filter(l=>l.type===type);if(!rows.length)return '';
  return `<${tag}><Tabula>${rows.map(l=>`<R><IenDiena>${l.date}T00:00:00</IenDiena><IenVeids>${type==='crypto'?'V':'A'}</IenVeids><IenKapAtsav>${D(l.proceeds!).toFixed(2)}</IenKapAtsav><IzdKapIegade>${D(l.cost!).toFixed(2)}</IzdKapIegade></R>`).join('')}</Tabula></${tag}>`;
 };
 return `<?xml version="1.0" encoding="utf-8"?>\n<DokDKv6 xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><NmrKods>${person.personalCode}</NmrKods><Gads>${report.year}</Gads>${quarter?`<Ceturksnis>${quarter}</Ceturksnis>`:''}<Epasts>${escape(person.email)}</Epasts><Talrunis>${escape(person.phone)}</Talrunis><Nerezidents>false</Nerezidents>${section('stock','IenakumiIznemotVirtualasValutas')}${section('crypto','IenakumiTikaiVirtualasValutas')}</DokDKv6>`;
}
