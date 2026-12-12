import {snapshotCache,state,type VaultWorkspace} from './vault-workspace';
import {taxDate} from './money';

export async function dashboardState(workspace:VaultWorkspace,year:number,signal?:AbortSignal){
  const cache=snapshotCache(workspace);
  const key=Number(taxDate(new Date().toISOString()).replaceAll('-',''))*10000+year;
  if(!cache||cache.has(key)||typeof Worker==='undefined'||workspace.rows.length<1000)return state(workspace,year);
  signal?.throwIfAborted();
  let worker:Worker|undefined;
  try{
    worker=new Worker(new URL('./valuation.worker.ts',import.meta.url),{type:'module'});
    const task=worker;
    const result=await new Promise<ReturnType<typeof state>>((resolve,reject)=>{
      const abort=()=>{finish();reject(Error('Workspace locked'));};
      const timer=setTimeout(()=>{finish();reject(Error('Calculation timed out'));},30000);
      const finish=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);};
      signal?.addEventListener('abort',abort,{once:true});
      task.onmessage=event=>{finish();resolve(event.data);};
      task.onerror=()=>{finish();reject(Error('Worker unavailable'));};
      task.postMessage({workspace:{...workspace,categoryOpenAiKey:undefined,history:[],identities:[],
        imports:workspace.imports.map(batch=>({...batch,raw:''}))},year});
    });
    signal?.throwIfAborted();
    result.categoryOpenAiKeySaved=!!workspace.categoryOpenAiKey;
    if(cache.size>=3)cache.delete(cache.keys().next().value!);
    cache.set(key,result);
    return result;
  }catch{
    signal?.throwIfAborted();
    return state(workspace,year);
  }finally{worker?.terminate();}
}
