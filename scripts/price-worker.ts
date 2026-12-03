import {collectPrices} from '../src/lib/price-worker';
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function run(){
  while(true){
    try{await collectPrices();}catch(e){ console.error('Price collection failed:',e instanceof Error?e.message:String(e)); }
    await pause(2*60*60*1000);
  }
}
void run();
