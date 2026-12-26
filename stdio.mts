// Codex can discover the tools before login. Only a tool call opens the private socket.
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {serve,SessionUnavailable,type Reader} from './mcp.mts';
import {validate} from './mirror.mts';

const relay=fileURLToPath(new URL('./wsl.py',import.meta.url));
const python=process.argv[2];
const client:Reader={
  async call(name,args) {
    validate(name,args);
    const request={jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}};
    const message=await new Promise<string>((resolve,reject)=>{
      const child=execFile(python,['-I','-B','-S',relay,'--request'],
        {timeout:170000,maxBuffer:262144},(err,out)=>{
          if(err) reject(new SessionUnavailable());
          else resolve(out);
        });
      child.stdin!.on('error',()=>reject(new SessionUnavailable()));
      child.stdin!.end(JSON.stringify(request)+'\n');
    });
    const reply=JSON.parse(message);
    if(reply.id!==1 || reply.jsonrpc!=='2.0' || !reply.result || reply.result.isError)
      throw new Error('Live call failed');
    return JSON.parse(reply.result.content[0].text);
  }
};
await serve(client,process.stdin,process.stdout);
