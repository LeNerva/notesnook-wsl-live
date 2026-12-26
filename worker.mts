// Started by wsl.py only. Login control is an inherited private socketpair.
// The MCP transport cannot request a prompt or supply login material.
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {Socket,createServer} from 'node:net';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {newClient,restrictHttp} from './client.mts';
import {check} from './mirror.mts';
import {localSession} from './mcp.mts';
import {sessionStore} from './session.mts';
import {fileURLToPath} from 'node:url';

const mode=process.argv[5];
check(process.argv[2]==='--private-worker' && process.argv.length===(mode==='once'?6:8) && process.getuid && process.getuid()!==0 &&
  ['once','remember','resume'].includes(mode));
const parent=new Socket({fd:Number(process.argv[3]),readable:true,writable:true});
const listenerFd=Number(process.argv[4]);
const lines=createInterface({input:parent,crlfDelay:Infinity})[Symbol.asyncIterator]();
const status=(s:string)=>parent.write(s+'\n');
let client:ReturnType<typeof newClient>|undefined;
let server:ReturnType<typeof createServer>|undefined;
let session:ReturnType<typeof localSession>|undefined;
let closing=false;
async function finish(code:number) {
  if(closing) return;
  closing=true;
  setTimeout(()=>process.exit(2),8000);
  session?.close();
  server?.close();
  try {
    const loggedOut = await client?.close();
    // Reserved supervisor result: failed operation, successful logout response.
    if (code === 1 && loggedOut === true) code = 20;
  } catch { code=2; }
  process.exit(code);
}
parent.on('close',()=>finish(1));
process.on('SIGTERM',()=>finish(0));
process.on('uncaughtException',()=>finish(1));
process.on('unhandledRejection',()=>finish(1));

async function ask(kind:string,attempt=1) {
  if(attempt>1) status('mfa-retry '+attempt);
  status(kind);
  const item=await lines.next();
  check(!item.done);
  const answer=JSON.parse(item.value);
  check(typeof answer==='string' && answer.length>0 && answer.length<4097);
  return answer;
}

try {
  process.umask(0o077);
  let diagnosing = true;
  const report = (stage:string,reason:string)=>{
    if (diagnosing && !closing && !parent.destroyed)
      status('diag '+stage+' '+reason);
  };
  restrictHttp(report);
  const root=new URL('./vendor/notesnook/packages/',import.meta.url);
  const require=createRequire(new URL('core/package.json',root));
  for(const [folder,version] of Object.entries({core:'8.1.3',crypto:'2.1.3',sodium:'2.1.3',
      logger:'2.1.3',intl:'1.0.0'})) {
    const meta=JSON.parse(readFileSync(new URL(folder+'/package.json',root),'utf8'));
    check(meta.name==='@notesnook/'+folder && meta.version===version);
  }
  // Read the pinned local manifest directly, independent of package export maps.
  const signalDir=new URL('core/node_modules/@microsoft/signalr/',root);
  check(JSON.parse(readFileSync(new URL('package.json',signalDir),'utf8')).version==='8.0.7');
  check(process.release.name==='node' && !('type' in process) && !process.versions.electron);
  check(require.resolve('@microsoft/signalr')===require.resolve('./node_modules/@microsoft/signalr'));
  const core=require('./dist/cjs/index.js');
  const {NNCrypto}=require('../crypto/dist/index.js');
  const signalR=require('@microsoft/signalr');
  client=newClient(core,new NNCrypto(),signalR,report);
  status('login');
  if(mode==='once') await client.login(ask);
  else {
    const store=sessionStore(fileURLToPath(new URL('.',import.meta.url)),report);
    if(mode==='resume') await client.resume(store);
    else {
      store.prepare();
      await client.login(ask,store);
    }
    status('remembered');
  }
  diagnosing=false;
  status('diag listener local');
  if(!closing) {
    session=localSession(client);
    server=createServer(session.accept);
    server.listen({fd:listenerFd});
    await once(server,'listening');
    setTimeout(()=>finish(0),30*60*1000);
    status('ready');
    await lines.next();
    await finish(0);
  }
} catch { await finish(1); }
