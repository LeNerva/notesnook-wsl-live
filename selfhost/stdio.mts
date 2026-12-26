// Run via docker exec -i. The desktop service retains the account and approvals.
import {serve,SessionUnavailable,type Reader} from '../mcp.mts';
import {check,validate} from '../mirror.mts';
import {desktopOrigin} from './access.mts';

check(process.env.NN_MODE==='desktop');
const relay:Reader={
  async call(name,args){
    validate(name,args);
    const response=await fetch(desktopOrigin+'/mcp',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(160000),
      headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})
    });
    if(!response.ok)throw new SessionUnavailable();
    const reply=await response.json();
    check(reply?.jsonrpc==='2.0'&&reply.id===1&&!reply.result?.isError);
    return JSON.parse(reply.result.content[0].text);
  }
};
await serve(relay,process.stdin,process.stdout);
