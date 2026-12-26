// The release verifier supplies a private loopback namespace and one-day test certificate.
import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import http from 'node:http';
import {readFileSync} from 'node:fs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {Script} from 'node:vm';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtempSync,writeFileSync,lstatSync,existsSync,symlinkSync,renameSync} from 'node:fs';
import {createGateway,verifyConfig} from './gateway.mts';
import {desktopOrigin,localPeer,accessControl} from './access.mts';

const random=()=>randomBytes(32).toString('hex');
const owner=random(),reader=random(),origin='https://127.0.0.1:18443';
const cert=readFileSync('/tmp/cert.pem'),key=readFileSync('/tmp/key.pem');
const cfg={owner,reader,origin,cert,key};
const query={query:'demo'};
const rpc=(method,params={})=>({jsonrpc:'2.0',id:1,method,params});
const search=rpc('tools/call',{name:'search_notes',arguments:query});
const read=rpc('tools/call',{name:'read_note',arguments:{id:'a'.repeat(32)}});
const send=(path,auth,data,headers={},method='POST')=>new Promise((resolve,reject)=>{
 const req=https.request(origin+path,{ca:cert,agent:false,method,headers:{
   'Content-Type':'application/json',Accept:'application/json, text/event-stream',
   ...(auth?{Authorization:'Bearer '+auth}:{}),...headers}},
   res=>{
     let s='';res.setEncoding('utf8');res.on('data',x=>s+=x);
     res.on('end',()=>resolve({status:res.statusCode,body:s&&path!=='/'?JSON.parse(s):s,headers:res.headers}));
   });
 req.on('error',reject);
 req.end(data===undefined?undefined:JSON.stringify(data));
});
const mcp=(data,auth=reader,headers={})=>send('/mcp',auth,data,headers);
const ctl=(action='state',extra={})=>send('/owner',owner,{action,...extra},{Origin:origin});
const state=async()=> (await ctl()).body;
async function setup(t,vault=false,limits={},settings=cfg) {
 const events=[],prompts=[];
 const fake=()=>({
   async login(ask){
     events.push('start');
     assert.equal(await ask('email'),'demo@example.invalid');
     assert.equal(await ask('choose-email'),'app');
     if(limits.retryCode)assert.equal(await ask('code-app',1),'000000');
     assert.equal(await ask('code-app',limits.retryCode?2:1),'012345');
     assert.equal(await ask('password'),'fixture-only');
     return limits.account??'fixture-user-id';
   },
   async call(name,args){
     events.push(name);prompts.push(args);
     if(limits.delay)await limits.delay;
     return name==='read_note'?{text:'fixture text'}:{matches:[{title:'example'}]};
   },
   async close(){events.push('close');return true}
 });
 const g=createGateway(vault?{...settings,email:'demo@example.invalid',password:'fixture-only'}:settings,
   fake,()=>events.push('stopped'),limits);
 g.server.listen(settings.desktop?8787:18443,'127.0.0.1');
 await once(g.server,'listening');
 t.after(async()=>{await g.close();g.server.closeAllConnections();await new Promise(r=>g.server.close(r))});
 return events;
}
async function login(vault=false){
 assert.equal((await ctl('start')).status,200);
 assert.equal((await ctl('start')).status,409);
 const qs=[['email','Demo@Example.invalid'],['choose-email','app'],['code-app','012345'],['password','fixture-only']];
 for(const [kind,value] of qs){
   if(vault&&['email','password'].includes(kind))continue;
   const s=await state();
   assert.equal(s.question.kind,kind);
   if(kind==='code-app'){
     assert.equal((await ctl('answer',{id:s.question.id,value:'123'})).status,409);
   }
   assert.equal((await ctl('answer',{id:s.question.id,value})).status,200);
   assert.equal((await ctl('answer',{id:s.question.id,value})).status,409);
 }
 assert.equal((await state()).phase,'ready');
}
async function pending(){
 for(let i=0;i<30;i++){const p=(await state()).pending;if(p)return p;await wait(5)}
 throw Error('No pending call');
}
test('requires two distinct full-length keys and canonical TLS origin',()=>{
 verifyConfig(cfg);
 for(const bad of [{owner:reader},{owner:'1'.repeat(64)},{reader:reader.slice(1)},{reader:'zz'.repeat(32)},
   {origin:'http://localhost'},{origin:origin+'/mcp'},{email:'demo@example.invalid'}]){
   assert.throws(()=>verifyConfig({...cfg,...bad}));
 }
});
test('HTTPS owner page has no secrets, strict CSP and valid inline script',async t=>{
 await setup(t);
 const page=await send('/',null,undefined,{},'GET');
 assert.equal(page.status,200);
 assert.match(page.headers['content-security-policy'],/frame-ancestors 'none'/);
 assert.equal(page.headers['cache-control'],'no-store');
 for(const x of [owner,reader,'__NONCE__','localStorage','innerHTML'])assert(!page.body.includes(x));
 new Script(page.body.split(/<script nonce="[^"]+">/)[1].split('</script>')[0]);
});
test('key separation, origin, mismatched authority, path and content controls',async t=>{
 const events=await setup(t);
 for(const token of [null,owner,random()])assert.equal((await mcp(search,token)).status,401);
 assert.equal((await send('/owner',reader,{action:'start'},{Origin:origin})).status,401);
 assert.equal((await send('/owner',owner,{action:'start'})).status,403);
 assert.equal((await mcp(search,reader,{Origin:'https://other.invalid'})).status,403);
 assert.equal((await mcp(search,reader,{Host:'127.0.0.1:8443'})).status,403);
 assert.equal((await mcp(search,reader,{'X-API-Key':reader})).status,401);
 assert.equal((await send('/mcp?key=invalid',reader,search)).status,404);
 assert.equal((await mcp(search,reader,{'Content-Type':'text/plain'})).status,415);
 assert.equal((await mcp(search,reader,{'MCP-Protocol-Version':'unknown'})).status,400);
 assert.equal((await mcp('A'.repeat(17000))).status,413);
 assert.equal((await send('/mcp',reader,undefined,{},'GET')).status,405);
 assert.deepEqual(events,[]);
});
test('stateless discovery via both supported headers with no account contact',async t=>{
 const events=await setup(t);
 const init=await mcp(rpc('initialize',{protocolVersion:'2025-06-18'}));
 assert.equal(init.body.result.protocolVersion,'2025-06-18');
 assert.equal((await mcp({jsonrpc:'2.0',method:'notifications/initialized'})).status,202);
 const tools=await mcp(rpc('tools/list'),null,{'X-API-Key':reader});
 assert.deepEqual(tools.body.result.tools.map(x=>x.name),['search_notes','read_note']);
 assert.equal((await mcp(search)).body.result.isError,true);
 assert.deepEqual(events,[]);
});
for(const vault of [false,true])test((vault?'Vault':'manual')+' login requires MFA and one approval per call',async t=>{
 const events=await setup(t,vault);
 await login(vault);
 const invalid=await mcp(rpc('tools/call',{name:'delete_note',arguments:{}}));
 assert(invalid.body.error);
 assert((await mcp(rpc('tools/call',{name:'search_notes',arguments:{query:''}}))).body.result.isError);
 assert(!(await state()).pending);
 const a=mcp(search), p=await pending();
 assert.equal(p.name,'search_notes');assert.deepEqual(p.args,query);
 assert.deepEqual(events,['start']);
 assert((await mcp(read)).body.result.isError);
 assert.equal((await ctl('decision',{id:'wrong',allow:true})).status,409);
 assert.equal((await ctl('decision',{id:p.id,allow:false})).status,200);
 assert((await a).body.result.isError);
 assert.deepEqual(events,['start']);
 for(const req of [search,read]){
   const reply=mcp(req), current=await pending();
   assert.equal((await ctl('decision',{id:current.id,allow:true})).status,200);
   assert.equal((await ctl('decision',{id:current.id,allow:true})).status,409);
   assert((await reply).body.result.content[0].text);
 }
 assert.deepEqual(events,['start','search_notes','read_note']);
 await ctl('logout');await wait(5);
 assert.deepEqual(events.slice(-2),['close','stopped']);
 assert((await mcp(read)).body.result.isError);
});
test('unanswered requests expire without a fetch',async t=>{
 const events=await setup(t,false,{approveMs:70});
 await login();
 assert((await mcp(search)).body.result.isError);
 assert.deepEqual(events,['start']);
});
test('an unfinished login expires but a signed-in gateway has no time limit',async t=>{
 await t.test('login deadline',async t=>{
   const events=await setup(t,false,{loginMs:50});
   await ctl('start');
   await wait(100);
   assert.deepEqual(events,['start','close','stopped']);
 });
 t.mock.timers.enable({apis:['setTimeout']});
 const events=await setup(t);
 await login();
 t.mock.timers.tick(24*60*60*1000);
 assert.equal((await state()).phase,'ready');
 assert.deepEqual(events,['start']);
 const req=mcp(search);
 await pending();
 await ctl('logout');
 assert((await req).body.result.isError);
 assert.deepEqual(events,['start','close','stopped']);
});
test('persistent approval applies only after reauthentication with the same account, origin and keys',async t=>{
 const approvalDir=mkdtempSync('/tmp/approval-'),settings={...cfg,approvalDir};
 const file=approvalDir+'/approval.sha256';
 const permit=(control,id)=>ctl('allow-always',{control,id});
 await t.test('require owner and current request, persist both tools without storing secrets',async t=>{
   const events=await setup(t,false,{},settings);
   const initial=await state();
   assert.equal((await permit(initial.control)).status,409);
   await login();
   const {control}=await state();
   assert.equal((await permit(initial.control)).status,409);
   const req=mcp(search),p=await pending();
   assert.equal((await permit(control)).status,409);
   assert.equal((await permit(control,'stale')).status,409);
   assert.equal((await send('/owner',reader,{action:'allow-always',control,id:p.id},{Origin:origin})).status,401);
   assert(!existsSync(file));
   const result=await permit(control,p.id);
   assert.equal(result.body.always,true);
   assert((await req).body.result.content);
   assert.equal((await permit(control,p.id)).status,409);
   assert((await mcp(read)).body.result.content);
   assert((await mcp(rpc('tools/call',{name:'delete_note',arguments:{}}))).body.error);
   assert((await mcp(rpc('tools/call',{name:'search_notes',arguments:{query:''}}))).body.result.isError);
   assert.deepEqual(events,['start','search_notes','read_note']);
   assert.equal(lstatSync(file).mode&0o777,0o600);
   const marker=readFileSync(file,'utf8');
   assert.match(marker,/^[a-f0-9]{64}$/);
   assert(![reader,owner].includes(marker));
   assert(!JSON.stringify(await state()).includes('fixture-user-id'));
   await ctl('logout');
   assert(existsSync(file));
 });
 const a=accessControl(settings);
 for(const [opts,url] of [[{owner:random()},origin],[{reader:random()},origin],[{},'https://other.invalid']]){
   const other=accessControl({...settings,...opts});
   assert(!other.approved(other.binding(url,'fixture-user-id')));
 }
 assert(a.approved(a.binding(origin,'fixture-user-id')));
 await t.test('different account still prompts',async t=>{
   const events=await setup(t,false,{account:'different-user'},settings);
   await login();
   assert(!(await state()).always);
   const reply=mcp(read),p=await pending();
   await ctl('decision',{id:p.id,allow:false});
   assert((await reply).body.result.isError);
   assert.deepEqual(events,['start']);
 });
 await t.test('same account resumes approval, revoke restores prompts',async t=>{
   const events=await setup(t,false,{},settings);
   assert((await mcp(search)).body.result.isError);
   assert(!(await state()).always);
   await login();
   const {control,always}=await state();
   assert(always);
   for(const req of [search,read])assert((await mcp(req)).body.result.content);
   assert.equal((await send('/owner',reader,{action:'revoke-approval',control},{Origin:origin})).status,401);
   assert.equal((await ctl('revoke-approval',{control})).status,200);
   assert.equal((await permit(control)).status,409);
   assert(!existsSync(file));
   const req=mcp(read),p=await pending();
   await ctl('decision',{id:p.id,allow:false});
   assert((await req).body.result.isError);
   assert.deepEqual(events,['start','search_notes','read_note']);
 });
 await t.test('revocation survives restart, ready page may explicitly opt in again',async t=>{
   await setup(t,false,{},settings);
   await login();
   const s=await state();
   assert(!s.always && !s.saved);
   assert.equal((await permit(s.control)).body.always,true);
 });
 await t.test('revoke while signed out',async t=>{
   await setup(t,false,{},settings);
   const s=await state();
   assert(s.saved && !s.always);
   assert.equal((await ctl('revoke-approval',{control:s.control})).status,200);
   assert(!existsSync(file));
 });
});
test('revocation suppresses a result while an automatic read is in progress',async t=>{
 const {promise,resolve}=Promise.withResolvers();
 const events=await setup(t,false,{delay:promise},{...cfg,approvalDir:mkdtempSync('/tmp/revoke-')});
 await login();
 const {control}= (await ctl('allow-always',{control:(await state()).control})).body;
 const req=mcp(read);
 for(let i=0;i<50 && events.length<2;i++)await wait(5);
 assert.deepEqual(events,['start','read_note']);
 assert.equal((await ctl('revoke-approval',{control})).status,200);
 resolve();
 assert((await req).body.result.isError);
});
test('no writable state or an expired request cannot grant automatic access',async t=>{
 const approvalDir=mkdtempSync('/tmp/unavailable-');
 const file=approvalDir+'/approval.sha256';
 symlinkSync('/tmp/cert.pem',file);
 assert.throws(()=>accessControl({...cfg,approvalDir}));
 renameSync(file,file+'.moved');
 const events=await setup(t,false,{approveMs:150},{...cfg,approvalDir});
 await login();
 const req=mcp(search),{id}=await pending();
 const control=(await state()).control;
 assert((await req).body.result.isError);
 assert.equal((await ctl('allow-always',{control,id})).status,409);
 renameSync(approvalDir,approvalDir+'-moved');
 assert.equal((await ctl('allow-always',{control})).status,503);
 assert(!(await state()).always);
 assert.deepEqual(events,['start']);
});
test('failed key attempts are throttled',async t=>{
 await setup(t);
 for(let i=0;i<12;i++)assert.equal((await mcp(search,null)).status,401);
 assert.equal((await mcp(search,null)).status,429);
});
test('desktop mode permits only direct loopback and manual login',()=>{
 verifyConfig({desktop:true,origin:desktopOrigin});
 for(const extra of [{owner},{reader},{origin},{queryKeys:true},{email:'demo@example.invalid'}])
   assert.throws(()=>verifyConfig({desktop:true,origin:desktopOrigin,...extra}));
 for(const ip of ['127.0.0.1','::1','::ffff:127.0.0.1'])assert(localPeer(ip,{}));
 for(const ip of ['192.168.1.1','172.17.0.1','10.0.0.1','::ffff:10.0.0.1','203.0.113.10',undefined])
   assert(!localPeer(ip,{'x-forwarded-for':['127.0.0.1']})&&!localPeer(ip,{}));
 for(const h of ['forwarded','x-forwarded-for','x-real-ip','via','x-forwarded-proto'])
   assert(!localPeer('127.0.0.1',{[h]:['127.0.0.1']}));
});
test('managed keys are owner-only, durable, revocable and can authorize a URL-only client',async t=>{
 const keyDir=mkdtempSync('/tmp/reader-');
 const managed={...cfg,reader:undefined,keyDir,queryKeys:true};
 assert.throws(()=>verifyConfig({...cfg,keyDir}));
 const events=await setup(t,false,{},managed);
 const list=rpc('tools/list');
 assert.equal((await mcp(list,null)).status,401);
 assert.equal((await send('/owner',null,{action:'create-key'},{Origin:origin})).status,401);
 const created=await ctl('create-key');
 const token=created.body.generated;
 assert.match(token,/^[0-9a-f]{64}$/);
 assert.equal(created.headers['cache-control'],'no-store');
 assert(!JSON.stringify(await state()).includes(token));
 assert.equal((await ctl('create-key')).status,409);
 assert(!readFileSync(keyDir+'/reader.sha256','utf8').includes(token));
 assert(accessControl(managed).reader(token));
 const path='/mcp?apikey='+token;
 assert.equal((await send(path,null,list)).status,200);
 assert.equal((await mcp(list,token)).status,200);
 assert.equal((await mcp(list,null,{'X-API-Key':token})).status,200);
 assert.equal((await send(path,token,list)).status,401);
 assert.equal((await send('/mcp?apikey='+owner,null,list)).status,401);
 assert.equal((await send(path+'&apikey='+token,null,list)).status,404);
 assert.equal((await send('/owner?apikey='+owner,null,{action:'state'},{Origin:origin})).status,404);
 assert.equal((await send('/owner',token,{action:'rotate-key'},{Origin:origin})).status,401);
 assert.deepEqual(events,[]);
 await login();
 const blocked=mcp(search,token);
 await pending();
 const rotated=(await ctl('rotate-key')).body.generated;
 assert.notEqual(rotated,token);
 assert.equal((await blocked).status,401);
 assert.deepEqual(events,['start']);
 assert.equal((await mcp(list,token)).status,401);
 assert.equal((await mcp(list,rotated)).status,200);
 assert((await ctl('allow-always',{control:(await state()).control})).body.always);
 const next=(await ctl('rotate-key')).body;
 assert(!next.always && !next.saved);
 assert((await ctl('allow-always',{control:next.control})).body.always);
 assert.equal((await ctl('revoke-key')).status,200);
 assert.equal((await mcp(list,next.generated)).status,401);
 assert(!(await state()).saved);
 assert(!accessControl(managed).configured());
});
test('static deployments reject query credentials by default and cannot replace mounted keys',async t=>{
 await setup(t);
 assert.equal((await ctl('create-key')).status,403);
 assert.equal((await ctl('rotate-key')).status,403);
 assert.equal((await send('/mcp?apikey='+reader,null,search)).status,404);
 await login();
 const s=await state();
 assert(!s.canRemember);
 assert.equal((await ctl('allow-always',{control:s.control})).status,409);
});
const local=(path,data,headers={})=>new Promise((resolve,reject)=>{
   const r=http.request(desktopOrigin+path,{agent:false,method:data?'POST':'GET',
     headers:{'Content-Type':'application/json',...headers}},res=>{
     let body='';res.on('data',x=>body+=x);res.on('end',()=>resolve({status:res.statusCode,body}));
   });
   r.on('error',reject);r.end(data?JSON.stringify(data):undefined);
});
test('packaged desktop login page and discovery work without certificates or keys',async t=>{
 const approvalDir=mkdtempSync('/tmp/desktop-state-');
 const saved=accessControl({approvalDir});
 saved.remember(saved.binding(desktopOrigin,'fixture-user-id'));
 const child=spawn(process.execPath,[fileURLToPath(new URL('./server.mts',import.meta.url))],{
   env:{NN_MODE:'desktop',NN_APPROVAL_DIR:approvalDir},stdio:'ignore'});
 t.after(()=>{if(child.exitCode===null)child.kill('SIGKILL')});
 let page;
 for(let i=0;i<80;i++){
   try{page=await local('/');break}catch(e){if(e.code!=='ECONNREFUSED')throw e;await wait(40)}
 }
 assert.equal(page?.status,200);
 assert.match(page.body,/const desktop=true/);
 const list=rpc('tools/list');
 assert.equal((await local('/mcp',list)).status,200);
 for(const h of [{Host:'example.invalid'},{Origin:'https://example.invalid'},{'X-Forwarded-For':'127.0.0.1'},{'X-API-Key':reader}])
   assert.equal((await local('/mcp',list,h)).status,403);
 assert.equal((await local('/owner',{action:'state'})).status,403);
 const idle=JSON.parse((await local('/owner',{action:'state'},{Origin:desktopOrigin})).body);
 assert.equal(idle.phase,'idle');
 assert(idle.saved && !idle.always);
 assert(JSON.parse((await local('/mcp',read)).body).result.isError);
 const revoke={action:'revoke-approval',control:idle.control};
 assert.equal((await local('/owner',revoke)).status,403);
 assert.equal((await local('/owner',revoke,{Origin:desktopOrigin})).status,200);
 assert(!accessControl({approvalDir}).hasApproval());
 assert.equal((await local('/owner',{action:'create-key'},{Origin:desktopOrigin})).status,403);
 const done=once(child,'exit');child.kill('SIGTERM');assert.equal((await done)[0],0);
});
test('packaged service boots idle and lists tools without starting sign-in',async t=>{
 const dir=mkdtempSync('/tmp/creds-');
 for(const [name,data] of Object.entries({reader,owner,cert,tls:key})){
   writeFileSync(dir+'/'+name,data,{mode:0o600});
 }
 const child=spawn(process.execPath,['--network-family-autoselection-attempt-timeout=1500',fileURLToPath(new URL('./server.mts',import.meta.url))],{
   env:{CREDENTIALS_DIRECTORY:dir,NN_BIND:'127.0.0.1',NN_ORIGIN:'https://127.0.0.1:8443',NN_VAULT:'no'},
   stdio:'ignore'});
 t.after(()=>{if(child.exitCode===null)child.kill('SIGKILL')});
 for(let i=0;i<50;i++){
   try{
     const data=await new Promise((resolve,reject)=>{
       const r=https.request('https://127.0.0.1:8443/mcp',{method:'POST',ca:cert,agent:false,
         headers:{'X-API-Key':reader,'Content-Type':'application/json',Accept:'application/json, text/event-stream'}},
         res=>{let out='';res.on('data',s=>out+=s);res.on('end',()=>resolve(out))});
       r.on('error',reject);r.end(JSON.stringify(rpc('tools/list')));
     });
     assert.deepEqual(JSON.parse(data).result.tools.map(x=>x.name),['search_notes','read_note']);
     const done=once(child,'exit');
     child.kill('SIGTERM');
     assert.equal((await done)[0],0);
     return;
   }catch(e){if(e.code!=='ECONNREFUSED')throw e;await wait(40)}
 }
 assert.fail('Packaged gateway did not start');
});

// Exercise the delivered page script with a minimal DOM, real TLS and a synthetic owner.
// This covers button routing and state transitions, not browser rendering or trust stores.
for(const desktop of [false,true])test((desktop?'Desktop stdio':'Managed HTTPS')+' HTML login, MFA retry, approval and logout',async t=>{
 const settings=desktop?{desktop,origin:desktopOrigin,approvalDir:mkdtempSync('/tmp/desktop-')}:
   {...cfg,keyDir:mkdtempSync('/tmp/ui-'),reader:undefined,queryKeys:true};
 const events=await setup(t,false,{retryCode:true},settings);
 const page=desktop?await local('/'):await send('/',null,undefined,{},'GET');
 const code=page.body.split(/<script nonce="[^"]+">/)[1].split('</script>')[0];
 class Element {
   children=[];
   constructor(tag){this.tag=tag}
   append(child){this.children.push(child)}
   replaceChildren(){this.children=[]}
   focus(){}
   all(){return [this,...this.children.flatMap(x=>x.all())]}
   querySelector(name){return this.all().find(x=>x.tag===name)}
 }
 const panel=new Element('div'),err=new Element('div');
 let poll,inflight;
 const document={querySelector:s=>s==='#content'?panel:err,createElement:tag=>new Element(tag)};
 const fetch=(path,init)=>{
   assert.equal(path,'/owner');assert.equal(init.headers['X-API-Key'],desktop?undefined:owner);
   const job=(desktop?local(path,JSON.parse(init.body),{Origin:desktopOrigin}).then(x=>({...x,body:JSON.parse(x.body)}))
     :send(path,null,JSON.parse(init.body),{...init.headers,Origin:origin}))
     .then(x=>({status:x.status,ok:x.status<300,json:async()=>x.body}));
   inflight=job;return job;
 };
 new Script(code).runInNewContext({document,fetch,AbortSignal,location:{origin},setInterval:fn=>{poll=fn}});
 async function settle(){
   await inflight;
   await wait(3);
 }
 async function submit(value,expectedType){
   const input=panel.querySelector('input');
   const row=panel.querySelector('form').children.find(el=>el.className==='actions');
   assert.deepEqual(row.children.map(el=>[el.textContent,el.type]),value===owner?
     [['Unlock controls','submit']]:[['Continue','submit'],['End session','button']]);
   assert.equal(input?.type,expectedType);input.value=value;
   panel.querySelector('form').onsubmit({preventDefault(){}});
   assert.equal(input.value,'');
   await settle();
 }
 async function click(title){
   const button=panel.all().find(x=>x.tag==='button'&&x.textContent===title);
   assert(button,title);
   button.onclick();await settle();
 }
 async function tick(){poll();await settle()}
 let token;
 if(desktop)await settle();
 else {
   await submit(owner,'password');
   await click('Create API key');await tick();
   token=panel.querySelector('pre').textContent;
   assert.match(token,/^[0-9a-f]{64}$/);
   assert(panel.all().some(el=>el.textContent===origin+'/mcp?apikey='+token));
   await click('Done');
   assert(!panel.all().some(el=>el.textContent?.includes(token)));
 }
 await click('Start sign-in');await tick();
 await submit('demo@example.invalid','email');await tick();
 await click('Authenticator app');await tick();
 await submit('000000','password');await tick();
 assert(panel.all().some(el=>el.textContent?.includes('attempt 2 of 3')));
 await submit('012345','password');await tick();
 await submit('fixture-only','password');await tick();
 assert(panel.all().some(el=>el.textContent==='Ready for requests'));
 assert(panel.all().some(el=>el.textContent==='Allow always'));
 assert(panel.all().some(el=>el.textContent?.includes('No session time limit')));
 let result;
 if(desktop){
   const child=spawn(process.execPath,[fileURLToPath(new URL('./stdio.mts',import.meta.url))],{env:{NN_MODE:'desktop'}});
   t.after(()=>{if(child.exitCode===null)child.kill('SIGKILL')});
   let stdout='';child.stdout.on('data',chunk=>stdout+=chunk);
   result=once(child,'close').then(([code])=>{
     assert.equal(code,0);
     const [list,body]=stdout.trim().split('\n').map(line=>JSON.parse(line));
     assert.equal(list.result.tools.length,2);
     return {body};
   });
   child.stdin.end(JSON.stringify(rpc('tools/list'))+'\n'+JSON.stringify(search)+'\n');
 } else result=mcp(search,token);
 for(let i=0;i<100;i++){
   await tick();
   if(panel.all().some(el=>el.textContent==='Allow once'))break;
   await wait(15);
 }
 await click(desktop?'Allow always':'Allow once');
 assert((await result).body.result.content);
 if(!desktop)await click('Allow always');
 assert(panel.all().some(el=>el.textContent?.includes(desktop?'All local programs':'All clients with the reader key')));
 const automatic=desktop?JSON.parse((await local('/mcp',read)).body):(await mcp(read,token)).body;
 assert(automatic.result.content);
 await click('Revoke approval');
 assert(panel.all().some(el=>el.textContent==='Allow always'));
 await click('End session');
 assert.deepEqual(events,['start','search_notes','read_note','close','stopped']);
});
