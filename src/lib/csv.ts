export function csv(rows:Record<string,unknown>[]) {
 if(!rows.length)return '';
 const fields=Object.keys(rows[0]);
 const cell=(value:unknown)=>{let text=String(value??'');if(/^[=+@\t\r]/.test(text)||(/^\-/.test(text)&&!/^\-\d+(\.\d+)?$/.test(text)))text="'"+text;return '"'+text.replace(/"/g,'""')+'"';};
 return [fields.map(cell).join(','),...rows.map(r=>fields.map(k=>cell(r[k])).join(','))].join('\r\n');
}
