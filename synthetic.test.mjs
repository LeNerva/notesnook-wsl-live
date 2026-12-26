// Future offline tests. No Core import, credentials, socket or network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Mirror} from './mirror.mts';
import {allowedRequest,pull,newClient} from './client.mts';
import {respond,localSession} from './mcp.mts';
import {Duplex} from 'node:stream';
const note=(id='n')=>({type:'note',id,contentId:'c'+id,title:'Garden '+id, dateModified:1});
const content=(id='n',data='Plant basil')=>({type:'tiptap',id:'c'+id,noteId:id,locked:false,data,dateModified:1});
const search=(reader,offset=0)=>reader.call('search_notes',{query:'basil',offset});
const read=(reader,id,offset=0)=>reader.call('read_note',{id,offset});
function fixture(){
  const pending=[];
  let calls=0;
  const reader=new Mirror(async emit=>{
    calls++;
    for(const row of pending.splice(0)) emit(row.noteId ? 'content':'note',row);
    return true;
  },async x=>x);
  return {pending,reader,calls:()=>calls};
}

test('all synced records, archive, paging, body minimization',async()=>{
  const {pending,reader}=fixture();
  for(let i=0;i<125;i++) pending.push({...note(String(i)),archived:i===0},content(String(i)));
  const first=await search(reader);
  assert.equal(first.matches.length,20);
  assert.equal(first.matches[0].archived,true);
  assert.equal(first.nextOffset,20);
  assert.doesNotMatch(JSON.stringify(first),/Plant/);
  assert.equal((await search(reader,120)).matches.length,5);
});

test('edit invalidates handle and deleted content disappears',async()=>{
  const {pending,reader}=fixture();
  pending.push(note(),content());
  const old=(await search(reader)).matches[0].id;
  pending.push(content('n','Basil in June'));
  await assert.rejects(read(reader,old));
  const current=(await search(reader)).matches[0].id;
  assert.equal((await read(reader,current)).text,'Basil in June');
  pending.push({...content(),deleted:true});
  assert.deepEqual((await search(reader)).matches,[]);
  pending.push(content(),{id:'n',deleted:true});
  assert.deepEqual((await search(reader)).matches,[]);
});

test('restricted records disappear from both title and body search',async()=>{
  const {pending,reader}=fixture();
  for(const row of [{...note(),type:'trash'},{...note(),localOnly:true},{...note(),conflicted:true},
      {...note(),expiryDate:{value:1}},{...content(),locked:true,data:{}},
      {...content(),locked:undefined},{...content(),noteId:'different'},{...content(),type:'tiny'}]){
    pending.push(note(),content(),row);
    assert.deepEqual((await reader.call('search_notes',{query:'Garden'})).matches,[]);
  }
});

test('Unicode pages and missing ID',async()=>{
  const {pending,reader}=fixture();
  pending.push(note(),content('n','🌱'.repeat(4001)));
  const id=(await reader.call('search_notes',{query:'Garden'})).matches[0].id;
  assert.equal((await read(reader,id)).nextOffset,4000);
  assert.equal((await read(reader,id,4000)).text,'🌱');
  await assert.rejects(read(reader,'0'.repeat(32)));
});

test('no cached response after incomplete refresh',async()=>{
  let calls=0;
  const reader=new Mirror(async emit=>{
    emit('note',note()); emit('content',content());
    return ++calls===1;
  },async x=>x);
  await search(reader);
  await assert.rejects(search(reader));
  await assert.rejects(search(reader));
  assert.equal(calls,2);
});

test('unchanged bodies are converted once but every operation fetches fresh data',async()=>{
  let count=0;
  const {pending,reader,calls}=fixture();
  reader.plainText=async text=>{count++;return text;};
  pending.push(note(),content());
  assert.equal((await reader.call('search_notes',{query:'garden'})).matches.length,1);
  assert.equal(count,0);
  await search(reader);
  await search(reader);
  assert.equal(count,1);
  pending.push(content('n','new body'));
  assert.equal((await search(reader)).matches.length,0);
  assert.equal(count,2);
  pending.push({...content(),locked:true});
  assert.equal((await search(reader)).matches.length,0);
  assert.equal(calls(),5);
});

test('idle and concurrent Codex relays share one sequential live fetch queue',async t=>{
  let release;
  const gate=new Promise(resolve=>{release=resolve});
  let calls=0;
  const session=localSession({async call(){
    const number=++calls;
    await gate;
    return number;
  }});
  t.after(()=>{release();session.close()});
  function connect(){
    const replies=[];
    const socket=new Duplex({read(){},write(data,_,done){replies.push(JSON.parse(data));done()}});
    session.accept(socket);
    const send=method=>socket.push(JSON.stringify({id:1,jsonrpc:'2.0',method,
      params:{name:'search_notes',arguments:{query:'test'}}})+'\n');
    return {replies,send,socket};
  }
  const idle=connect(), a=connect(), b=connect(), cancelled=connect();
  a.send('tools/call'); b.send('tools/call'); cancelled.send('tools/call');
  idle.send('tools/list');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(idle.replies[0].result.tools.length,2);
  assert.equal(calls,1);
  cancelled.socket.destroy();
  release();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,2);
  assert.equal(a.replies[0].result.content[0].text,'1');
  assert.equal(b.replies[0].result.content[0].text,'2');
  session.close();
  assert.ok(idle.socket.destroyed && a.socket.destroyed && b.socket.destroyed);
});

test('MCP never exposes sign-in, writes, control commands or raw errors',async()=>{
  const {reader,calls}=fixture();
  const rpc=(method,params)=>respond(reader,{jsonrpc:'2.0',id:1,method,params});
  const {tools}=(await rpc('tools/list')).result;
  assert.deepEqual(tools.map(t=>t.name),['search_notes','read_note']);
  assert.ok(tools.every(t=>t.annotations.readOnlyHint));
  for(const name of ['login','send','update','delete','register','create_inbox_note'])
    assert.equal((await rpc('tools/call',{name})).error.code,-32602);
  for(const args of [{query:' '},{query:'x',url:'private'},{query:'b',offset:-1}])
    assert.equal((await rpc('tools/call',{name:'search_notes',arguments:args})).result.isError,true);
  assert.equal(calls(),0);
});

test('HTTP allowlist restricts origin, routes and actions',()=>{
  const api='https://api.notesnook.com';
  const auth='https://auth.streetwriters.co';
  assert.equal(allowedRequest(api+'/users',{method:'GET'}),true);
  assert.equal(allowedRequest(api+'/devices?deviceId='+'0'.repeat(24),{method:'POST'}),true);
  for(const url of [api+'/users',api+'/users/reset',api+'/notes',auth+'/connect/token',
                    'https://other.invalid/users','https://inbox.notesnook.com/'])
    assert.equal(allowedRequest(url,{method:'POST'}),false);
  assert.equal(allowedRequest(api+'/devices',{method:'DELETE'}),false);
});

test('only V4 fetch invoked, only note/content decrypted, mismatched envelope stops sync',async()=>{
  for(const bad of [false,true]){
    let stops=0, decoded=0;
    const handlers={};
    const hub={
      on:(event,fn)=>{handlers[event]=fn;},start:async()=>{},stop:async()=>{stops++;},
      async invoke(method,device){
        assert.equal(method,'RequestFetchV4');
        assert.equal(device,'mock-device');
        await handlers.SendItems({type:'attachment',items:[{}]});
        await handlers.SendInboxItems([]);
        await handlers.SendItems({type:'note',items:[{v:6.1,id:bad?'wrong':'n'}]});
        return {synced:true};
      }
    };
    const op=pull({hub,device:'mock-device',decode:async()=>{decoded++;return note();},accept:()=>{}});
    if(bad) await assert.rejects(op);
    else assert.equal(await op,true);
    assert.equal(stops,1);
    assert.equal(decoded,1);
  }
});

test('separate identity, MFA, memory-only state and fetch transport through injected doubles',async()=>{
  const kv={},events={},asks=[],invocations=[];
  let logout=false;
  class Database{
    constructor(){
      this.eventManager={subscribe:(n,fn)=>{events[n]=fn;}};
      this.syncer={sync:{},devices:{get:async()=>kv.read('deviceId')}};
      this.tokenManager={
        getToken:async()=>kv.read('token'),getAccessToken:async()=>true,
        revokeToken:async()=>{logout=true;}
      };
      this.user={
        authenticateEmail:async()=>{await kv.write('token',{scope:'auth:grant_types:mfa'});return {primaryMethod:'app'};},
        authenticateMultiFactorCode:async()=>kv.write('token',{scope:'auth:grant_types:mfa_password'}),
        authenticatePassword:async email=>{
          await kv.writeUser({id:'synthetic',email});
          await kv.write('token',{scope:'notesnook.sync'});
          await kv.write('deviceId','mock-device');
          await this.storage.deriveCryptoKey({password:true,salt:true});
        },
        getUser:async()=>kv.read('user'),
        getDataEncryptionKeys:async()=>[{version:1,key:true}]
      };
    }
    host(){} setup(opts){this.storage=opts.storage;} kv(){return kv;}
  }
  class HubConnectionBuilder{
    withUrl(url,opts){assert.equal(opts.skipNegotiation,true);return this;}
    configureLogging(){return this;}
    build(){
      const handlers={};
      return {on:(name,fn)=>{handlers[name]=fn;},stop:async()=>{},start:async()=>{},
        async invoke(method){
          invocations.push(method);
          for(const row of [note(),content()]) await handlers.SendItems({
            type:row.noteId?'content':'note',items:[{id:row.id,v:6.1,keyVersion:1,row}]});
          return {synced:true};
        }};
    }
  }
  const reader=newClient({CURRENT_DATABASE_VERSION:6.1,Database,
    EVENTS:{userLoggedOut:'off',userSessionExpired:'expired'},
    getContentFromData:async(_,html)=>({toTXT:()=>html})},
    {exportKey:async()=>({key:true}),decrypt:async(_,item)=>JSON.stringify(item.row)},
    {HubConnectionBuilder,HttpTransportType:{WebSockets:1},LogLevel:{None:6}});
  await assert.rejects(search(reader));
  await reader.login(async kind=>{asks.push(kind);return kind==='email'?'mock@example.invalid':kind==='code-app'?'012345':'fixture';});
  assert.deepEqual(asks,['email','code-app','password']);
  assert.equal((await search(reader)).matches.length,1);
  assert.deepEqual(invocations,['RequestFetchV4']);
  events.expired();
  await assert.rejects(search(reader));
  await reader.close();
  assert.equal(logout,true);
});

test('nonempty and malformed Inbox deliveries prevent a successful refresh',async()=>{
  for(const batch of [[{id:'synthetic'}],null,{}]) {
    const handlers={};
    let ack,stopped=false;
    const hub={
      on:(event,fn)=>{handlers[event]=fn;},start:async()=>{},stop:async()=>{stopped=true;},
      async invoke(){
        ack=await handlers.SendInboxItems(batch);
        return {synced:true}; // Even an unexpected positive result must not publish.
      }
    };
    await assert.rejects(pull({hub,device:'fixture',decode:assert.fail,accept:assert.fail}));
    assert.equal(ack,false);
    assert.equal(stopped,true);
  }
});
