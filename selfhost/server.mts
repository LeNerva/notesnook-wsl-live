import {createRequire} from 'node:module';
import {lstatSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {desktopOrigin} from './access.mts';
import {createGateway} from './gateway.mts';
import {newClient,restrictHttp} from '../client.mts';
import {check} from '../mirror.mts';

const expected=readFileSync(new URL('../.node-version',import.meta.url),'utf8').trim();
check(process.platform==='linux' && process.getuid && process.getuid()!==0 && process.version==='v'+expected
  && ['arm64','x64'].includes(process.arch) && (process.report?.getReport() as {header?:{glibcVersionRuntime?:string}})?.header?.glibcVersionRuntime);
if(process.argv[2]==='--check-build'){
  // Library loading only. No listener, credentials, login, or service request.
  globalThis.fetch=async()=>{throw Error('Offline preflight')};
  const probe=makeClient();
  check(await probe.close()===false);
  console.log('Pinned Core and native modules loaded');
  process.exit(0);
}
const env=process.env;
const mode=env.NN_MODE??'hosted';
check(mode==='desktop'||mode==='hosted');
check(['yes','no'].includes(env.NN_QUERY_KEY??'no'));
function configuration(){
  const approvalDir=env.NN_APPROVAL_DIR;
  if(mode==='desktop'){
    check(!env.NN_ORIGIN && !env.NN_BIND && !env.NN_KEY_DIR && env.NN_VAULT!=='yes' && env.NN_QUERY_KEY!=='yes');
    return {desktop:true,origin:desktopOrigin,approvalDir};
  }
  const dir=env.CREDENTIALS_DIRECTORY??'/run/nn-mcp';
  check(dir && env.NN_ORIGIN);
  const read=(name:string)=>readFileSync(join(dir,name),'utf8');
  const keyDir=env.NN_KEY_DIR;
  if(keyDir)check(!lstatSync(join(dir,'reader'),{throwIfNoEntry:false}));
  return {origin:env.NN_ORIGIN,cert:read('cert'),key:read('tls'),owner:read('owner'),
    reader:keyDir?undefined:read('reader'),keyDir,approvalDir,queryKeys:env.NN_QUERY_KEY==='yes',
    ...(env.NN_VAULT==='yes'?{email:read('email'),password:read('password')}:{})};
}
function makeClient(){
  restrictHttp();
  const root=new URL('../vendor/notesnook/packages/',import.meta.url);
  const require=createRequire(new URL('core/package.json',root));
  for(const [folder,version] of Object.entries({core:'8.1.3',crypto:'2.1.3',sodium:'2.1.3',
      logger:'2.1.3',intl:'1.0.0'})) {
    const meta=JSON.parse(readFileSync(new URL(folder+'/package.json',root),'utf8'));
    check(meta.name==='@notesnook/'+folder && meta.version===version);
  }
  const signal=new URL('core/node_modules/@microsoft/signalr/package.json',root);
  check(JSON.parse(readFileSync(signal,'utf8')).version==='8.0.7');
  check(require.resolve('@microsoft/signalr')===require.resolve('./node_modules/@microsoft/signalr'));
  const core=require('./dist/cjs/index.js');
  const {NNCrypto}=require('../crypto/dist/index.js');
  const sodium=createRequire(new URL('sodium/package.json',root));
  check(typeof sodium('sodium-native').randombytes_buf==='function');
  return newClient(core,new NNCrypto(),require('@microsoft/signalr'));
}
const {server,close}=createGateway(configuration(),makeClient,revoked=>{
  console.error(revoked?'Logout acknowledged':'Logout unconfirmed or no session');
  server.close();
  server.closeAllConnections();
  process.exit(0);
});
process.once('SIGTERM',close);
process.once('SIGINT',close);
process.once('uncaughtException',()=>{void close()});
process.once('unhandledRejection',()=>{void close()});
if(mode==='desktop')server.listen(8787,'127.0.0.1');
else server.listen(8443,env.NN_BIND??'0.0.0.0');
