import {state,type VaultWorkspace} from './vault-workspace';

// The worker receives a transient copy, never a private key or an AI credential.
self.onmessage=({data}:{data:{workspace:VaultWorkspace;year:number}})=>{
 self.postMessage(state(data.workspace,data.year));
};
