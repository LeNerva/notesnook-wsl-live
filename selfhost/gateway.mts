// Single-owner gateway. Loopback desktop or authenticated hosted HTTPS.
import {createServer as httpsServer} from 'node:https';
import {createServer as httpServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {randomBytes} from 'node:crypto';
import {accessControl,credential,desktopOrigin,localPeer,type Access} from './access.mts';
import {readFileSync} from 'node:fs';
import {respond} from '../mcp.mts';
import {validate} from '../mirror.mts';
import type {newClient} from '../client.mts';

type Config=Access & {origin:string,desktop?:boolean,queryKeys?:boolean,
  cert?:string,key?:string,email?:string,password?:string};
type Limits={loginMs?:number,approveMs?:number};
type Question={kind:string,id:string,attempt?:number,resolve:(value:string)=>void,reject:(err:Error)=>void};
type Pending={id:string,name:string,args:unknown,connected:()=>boolean,decide:(allow:boolean)=>void};
type Client=ReturnType<typeof newClient>;

const id=()=>randomBytes(16).toString('hex');
const keyFormat=/^[0-9a-f]{64}$/;
const versions=['2024-11-05','2025-03-26','2025-06-18','2025-11-25','2026-07-28'];
const plain=(x:unknown):x is Record<string,unknown>=>!!x && typeof x==='object' && !Array.isArray(x);
const validEmail=(x:unknown)=>typeof x==='string' && x.length<=320 && /^[^\s@\p{C}]+@[^\s@\p{C}]+$/u.test(x);

export function verifyConfig({owner,reader,origin,email,password,desktop,keyDir,queryKeys}:Config) {
  if(desktop===true){
    if(origin!==desktopOrigin || [email,password,owner,reader,keyDir].some(x=>x!==undefined) || queryKeys)
      throw Error('Desktop mode is loopback only with manual login');
    return;
  }
  if(!!keyDir===(reader!==undefined))throw Error('Choose exactly one reader key source');
  for(const k of keyDir?[owner]:[owner,reader]){
    if(typeof k!=='string' || !keyFormat.test(k) || new Set(k).size<10) throw Error('Generate independent random 32-byte hex keys');
  }
  if(owner===reader) throw Error('Keys must differ');
  const u=new URL(origin);
  if(u.protocol!=='https:' || u.origin!==origin || !u.hostname) throw Error('Expected canonical HTTPS origin');
  if(email!==undefined || password!==undefined){
    if(!validEmail(email)||typeof password!=='string'||!password||password.length>4096) throw Error('Invalid Vault pair');
  }
}

export function createGateway(config:Config,makeClient:()=>Client,stop:(revoked:boolean)=>void,limits:Limits={}) {
  verifyConfig(config);
  const {origin,cert,key,desktop=false,queryKeys=false}=config;
  const access=accessControl(config);
  let generation=0;
  let account:string|undefined,control=id();
  const binding=()=>account && access.binding(origin,account);
  const always=()=>access.approved(binding());
  const host=new URL(origin).host;
  const wire=readFileSync(new URL('./owner.html',import.meta.url),'utf8');
  let phase='idle',busy=false;
  let question:Question|undefined, pending:Pending|undefined, client:Client|undefined;
  let timer:NodeJS.Timeout|undefined, ending:Promise<void>|undefined;
  const vault=config.email!==undefined;
  const state=()=>({phase,vault,managed:!!config.keyDir,configured:access.configured(),queryKeys,
    control,always:always(),saved:access.hasApproval(),canRemember:access.canRemember && !!binding(),
    question:question && {kind:question.kind,id:question.id,attempt:question.attempt},
    pending:pending && {name:pending.name,args:pending.args,id:pending.id}});
  function close() {
    if(ending) return ending;
    phase='closing';
    account=undefined;
    clearTimeout(timer);
    question?.reject(Error('Cancelled'));
    question=undefined;
    pending?.decide(false);
    pending=undefined;
    ending=(async()=>{
      const watchdog=setTimeout(()=>stop(false),9000);
      let revoked=false;
      try{ revoked=await client?.close()===true; }catch{}
      clearTimeout(watchdog);
      phase=revoked?'logged-out':'logout-unconfirmed';
      // Discard the in-memory Core session and mirror on shutdown.
      stop(revoked);
    })();
    return ending;
  }
  function ask(kind:string,attempt?:number):Promise<string> {
    if(phase!=='login') throw Error('Stopped');
    if(vault && (kind==='email'||kind==='password')) return Promise.resolve(config[kind]!);
    return new Promise((resolve,reject)=>{question={kind,id:id(),attempt,resolve,reject}});
  }
  async function start() {
    phase='login';
    timer=setTimeout(()=>{void close()},limits.loginMs??300000);
    timer.unref();
    try{
      client=makeClient();
      const user=await client.login(ask);
      if(phase!=='login')return;
      clearTimeout(timer);
      account=user;
      control=id();
      phase='ready';
    }catch{void close()}
  }
  function answer({value,id:ref}:Record<string,unknown>) {
    if(!question || question.id!==ref || typeof value!=='string'||!value||value.length>4096)return false;
    const {kind,resolve}=question;
    if(kind==='email'){
      const address=value.trim().toLowerCase();
      if(!validEmail(address))return false;
      value=address;
    }else if(kind.startsWith('code-')){
      if(!/^[0-9]{6}$/.test(value))return false;
    }else if(kind.startsWith('choose-')){
      if(!['app',kind.slice(7)].includes(value))return false;
    }else if(kind!=='password')return false;
    question=undefined;
    resolve(value as string);
    return true;
  }

  async function call(name:string,args:unknown,res:ServerResponse) {
    validate(name,args);
    if(phase!=='ready'||busy||res.destroyed)throw Error('Unavailable');
    busy=true;
    try{
      const accepted=always() || await new Promise<boolean>(resolve=>{
        const ref=id();
        const alarm=setTimeout(()=>decide(false),limits.approveMs??45000);
        const cancel=()=>decide(false);
        function decide(allow:boolean){
          if(pending?.id!==ref)return;
          clearTimeout(alarm);
          res.off('close',cancel);
          pending=undefined;
          resolve(allow);
        }
        pending={name,args,id:ref,connected:()=>!res.destroyed,decide};
        res.once('close',cancel);
      });
      if(!accepted||phase!=='ready'||res.destroyed)throw Error('Denied');
      if(!client)throw Error('Unavailable');
      const revision=control;
      const data=await client.call(name,args);
      if(phase!=='ready'||revision!==control)throw Error('Expired');
      return data;
    }finally{busy=false}
  }

  const failures=new Map<string,{until:number,count:number}>();
  async function handle(req:IncomingMessage,res:ServerResponse) {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    const send=(status:number,data?:unknown)=>{
      if(res.destroyed||res.writableEnded)return;
      res.writeHead(status,{'Content-Type':'application/json'});
      res.end(data===undefined?undefined:JSON.stringify(data));
    };
    const h=req.headersDistinct;
    const ip=req.socket.remoteAddress;
    if(!ip || !req.url || (desktop && !localPeer(ip,h)))return send(403);
    if(h.host?.length!==1||req.headers.host!==host||
       (h.origin && (h.origin.length!==1||req.headers.origin!==origin)))return send(403);
    if(req.url==='/'&&req.method==='GET'){
      const nonce=id();
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8',
        'Content-Security-Policy':"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; connect-src 'self'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'"});
      return res.end(wire.replaceAll('__NONCE__',nonce).replace('__DESKTOP__',String(desktop)));
    }
    const admin=req.url==='/owner';
    // Compatibility option for non-OAuth clients only. Never accept owner keys in URLs.
    const query=queryKeys && !desktop ? /^\/mcp\?apikey=([0-9a-f]{64})$/.exec(req.url)?.[1] : undefined;
    if(!admin && req.url!=='/mcp' && !query)return send(404);
    if(admin && req.headers.origin!==origin)return send(403);
    if(desktop && (h.authorization||h['x-api-key']))return send(403);
    const revision=generation;
    const prev=failures.get(ip);
    const now=Date.now();
    if(prev && prev.until>now && prev.count>=12)return send(429);
    if(!desktop && !(admin?access.owner:access.reader)(credential(h,query))){
      if(failures.size>=2048)failures.delete(failures.keys().next().value!);
      failures.set(ip,prev && prev.until>now?{...prev,count:prev.count+1}:{until:now+60000,count:1});
      res.setHeader('WWW-Authenticate','Bearer realm="notesnook"');
      return send(401);
    }
    if(req.method!=='POST'){res.setHeader('Allow','POST');return send(405)}
    if(h['content-type']?.length!==1||h['content-type'][0].split(';')[0].trim().toLowerCase()!=='application/json')return send(415);
    const protocol=h['mcp-protocol-version'];
    if(!admin && protocol && (protocol.length!==1||!versions.includes(protocol[0])))return send(400);
    if(Number(req.headers['content-length'])>16384)return send(413);
    const chunks=[];
    let bytes=0;
    for await (const chunk of req){
      bytes+=chunk.length;
      if(bytes>16384)return send(413);
      chunks.push(chunk);
    }
    let msg:unknown;
    try{msg=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{return send(400)}
    if(!plain(msg))return send(400);
    if(admin){
      switch(msg.action){
        case 'state':break;
        case 'create-key':
        case 'rotate-key':
        case 'revoke-key':{
          if(!config.keyDir || desktop)return send(403);
          if(!['idle','ready'].includes(phase) ||
             (msg.action==='create-key')===access.configured())return send(409);
          let generated;
          try{
            if(msg.action==='revoke-key')access.revoke();
            else generated=access.rotate();
          }catch{return send(503)}
          generation++;
          control=id();
          pending?.decide(false);
          return send(200,{...state(),generated});
        }
        case 'start':if(phase!=='idle')return send(409);void start();break;
        case 'answer':if(!answer(msg))return send(409);break;
        case 'decision':
          if(!pending||msg.id!==pending.id||typeof msg.allow!=='boolean')return send(409);
          pending.decide(msg.allow);break;
        case 'allow-always':{
          const scope=binding();
          if(phase!=='ready'||!scope||!access.canRemember||always()||msg.control!==control||
             (pending ? msg.id!==pending.id||!pending.connected() : busy||msg.id!==undefined))return send(409);
          try{access.remember(scope)}catch{return send(503)}
          control=id();
          pending?.decide(true);
          break;
        }
        case 'revoke-approval':
          if(!['ready','idle'].includes(phase)||msg.control!==control||!access.hasApproval())return send(409);
          try{access.revokeApproval()}catch{send(503);void close();return}
          control=id();
          break;
        case 'logout':send(202,{phase:'closing'});void close();return;
        default:return send(400);
      }
      return send(200,state());
    }
    if(revision!==generation)return send(401);
    if(msg.jsonrpc!=='2.0'||typeof msg.method!=='string'||(msg.params!==undefined&&!plain(msg.params)))return send(400);
    if(msg.id===undefined)return send(202);
    const reply=await respond({call:(name,args)=>call(name,args,res)},msg as Parameters<typeof respond>[1]);
    if(revision!==generation)return send(401);
    send(200,reply);
  }
  const options={maxHeaderSize:8192,requestTimeout:15000,headersTimeout:10000,keepAliveTimeout:5000};
  const server=desktop?httpServer(options):httpsServer({...options,cert,key,minVersion:'TLSv1.2'});
  server.on('request',(req:IncomingMessage,res:ServerResponse)=>{handle(req,res).catch(()=>{if(!res.headersSent)res.writeHead(400);res.end()})});
  server.maxConnections=64;
  server.setTimeout(160000,s=>s.destroy());
  return {server,close};
}
