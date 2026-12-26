import test from 'node:test';
import assert from 'node:assert/strict';
import {newClient} from './client.mts';

function sessionFixture(change={}) {
  const events=[],memory={},diagnostics=[];
  const token={scope:'notesnook.sync offline_access',access_token:'fixture',refresh_token:'mock',
    expires_in:3600,t:Date.now()};
  const user={id:'test',email:'unit@example.invalid',salt:'test-salt',dataEncryptionKey:{},...change};
  const store={
    load:()=>({userId:'test',salt:'test-salt',master:'test-key',token}),
    save:value=>events.push(['saved',value.token.refresh_token])
  };
  class Database {
    host(){}
    kv(){return memory;}
    setup({storage}){this.storage=storage;}
    constructor(){
      this.eventManager={subscribe(){}};
      this.tokenManager={getToken:async()=>memory.read('token'),revokeToken:async()=>events.push('revoked')};
      this.syncer={sync:{},devices:{
        get:async()=>memory.read('deviceId'),
        register:async()=>{events.push('register');await memory.write('deviceId','fake-device');}
      }};
      this.user={
        authenticateEmail:async()=>{await memory.write('token',{scope:'auth:grant_types:mfa_password'});},
        authenticatePassword:async()=>{
          await memory.write('token',token);
          await this.syncer.devices.register();
          await this.storage.deriveCryptoKey({password:'synthetic',salt:user.salt});
        },
        getUser:async()=>user,
        fetchUser:async()=>{
          events.push('profile');
          await memory.write('token',{...token,refresh_token:'rotated'});
          await memory.writeUser(user);
          return user;
        },
        getDataEncryptionKeys:async()=>{
          assert.equal(await this.storage.getCryptoKey(),'test-key');
          events.push('keys');
          if(user.dataEncryptionKey==null)
            return [{version:0,key:{key:'test-key',salt:user.salt}}];
          return [{version:1,key:{key:'synthetic'}}];
        }
      };
    }
  }
  const client=newClient({Database,CURRENT_DATABASE_VERSION:6.1,EVENTS:{}},
    {exportKey:async()=>({key:'test-key'})},{},(stage,reason)=>diagnostics.push([stage,reason]));
  return {client,events,store,token,diagnostics,ask:async kind=>kind==='email'?user.email:'synthetic'};
}

test('remember is opt-in and ordinary sessions still revoke',async()=>{
  for(const remember of [true,false]) {
    const {client,events,store,ask}=sessionFixture();
    await client.login(ask,remember?store:undefined);
    await client.close();
    assert.deepEqual(events,remember?['register','keys',['saved','mock']]:['register','revoked']);
  }
});
test('Core direct master key profiles retain their key layout through rotation',async()=>{
  for(const revision of [undefined,0,7]) {
    const profile={dataEncryptionKey:undefined,revision};
    const first=sessionFixture(profile);
    let record;
    const store={save:value=>{record=structuredClone(value);},load:()=>record};
    await first.client.login(first.ask,store);
    assert.equal(await first.client.close(),false);
    assert.equal(record.legacyRevision,revision??null);
    const next=sessionFixture(profile);
    await next.client.resume(store);
    assert.equal(await next.client.close(),false);
    assert.equal(record.token.refresh_token,'rotated');
    assert.equal(record.legacyRevision,revision??null);
    assert.deepEqual(next.events,['profile','keys','register']);
    for(const change of [{revision:12},{dataEncryptionKey:{}},{legacyDataEncryptionKey:{}},
        {salt:'changed'},{id:'changed'},{pendingKeys:{}}]) {
      const stale=sessionFixture({...profile,...change});
      await assert.rejects(stale.client.resume(store));
      assert(!stale.events.includes('register'));
      await stale.client.close();
    }
  }
});
test('failed enrollment stops before serving, reports only fixed labels and revokes',async()=>{
  for(const [reason,changes] of [
    ['refresh',{scope:'notesnook.sync'}],['refresh',{refresh_token:''}],
    ['access',{access_token:''}],['lifetime',{expires_in:0}],['write',{}]
  ]) {
    const {client,token,events,ask,store,diagnostics}=sessionFixture();
    Object.assign(token,changes);
    store.save=()=>{throw new Error('fixture private error');};
    await assert.rejects(client.login(ask,store),/^Error: Session storage unavailable$/);
    if(reason!=='write')assert.deepEqual(diagnostics.at(-1),['storage',reason]);
    await assert.rejects(client.call('search_notes',{query:'test'}));
    assert.equal(await client.close(),true);
    assert.equal(events.at(-1),'revoked');
  }
});
test('resume persists rotation, verifies keys and registers a fresh mirror device',async()=>{
  const {client,events,store}=sessionFixture();
  await client.resume(store);
  await client.close();
  assert.deepEqual(events,['profile',['saved','rotated'],'keys','register']);
});
test('invalid scope, profile mismatch, changed keys and failed rotation cannot start a session',async()=>{
  for(const change of [{id:'different'},{salt:'different'},{pendingKeys:{}},{dataEncryptionKey:null},
    {badScope:true},{badStore:true},{revoked:true}]) {
    const {client,events,store,token}=sessionFixture(change);
    if(change.badScope)token.scope='auth:grant_types:mfa';
    if(change.badStore)store.save=()=>{throw new Error('storage unavailable')};
    if(change.revoked)token.refresh_token='';
    await assert.rejects(client.resume(store));
    await assert.rejects(client.call('search_notes',{query:'test'}));
    assert(!events.includes('register'));
    await client.close();
  }
});

const wrongCode=()=>Object.assign(new Error('Please provide a valid multi-factor authentication code.'),
  {status:400,code:'invalid_mfa'});

function fixture(primaryMethod,secondaryMethod,choice,code='012345',behavior='ok'){
  let scope;
  const events=[],kv={},attempts=[];
  class Database{
    constructor(){
      this.eventManager={subscribe(){}};
      this.syncer={sync:{},devices:{get:async()=> 'fixture-device'}};
      this.tokenManager={getToken:async()=>({scope})};
      this.mfa={sendCode:async method=>events.push('send-'+method)};
      this.user={
        authenticateEmail:async address=>{
          assert.equal(address,'unit@example.invalid');
          scope='auth:grant_types:mfa';
          return {primaryMethod,secondaryMethod};
        },
        authenticateMultiFactorCode:async (value,method)=>{
          events.push('verify-'+method);
          if(behavior instanceof Error) throw behavior;
          if(value==='000000')throw wrongCode();
          assert.equal(value,'012345');
          if(behavior==='reject') throw new Error('fixture rejection');
          if(behavior==='ok') scope='auth:grant_types:mfa_password';
        },
        authenticatePassword:async ()=>{
          assert.equal(scope,'auth:grant_types:mfa_password');
          events.push('verified-password-step');
          await this.storage.deriveCryptoKey({password:true,salt:true});
        },
        getUser:async()=>({email:'unit@example.invalid'})
      };
    }
    kv(){return kv;}
    host(){}
    setup({storage}){this.storage=storage;}
  }
  const c=newClient({Database,CURRENT_DATABASE_VERSION:6.1,EVENTS:{}},{exportKey:async()=>({key:true})},{});
  return {events,attempts,run:()=>c.login(async (key,attempt)=>{
    events.push(key);
    if(key==='email')return '  UNIT@example.invalid  ';
    if(key.startsWith('choose-')) return choice;
    if(key.startsWith('code-')) {
      attempts.push(attempt);
      return Array.isArray(code)?code.shift():code;
    }
    if(key==='password')return 'synthetic';
    throw new Error('unexpected prompt');
  })};
}
for(const method of ['app','email','sms']){
  test(method+' prompts for a fresh code after rejection without resending',async()=>{
    const f=fixture(method,undefined,undefined,['000000','012345']);
    await f.run();
    assert.deepEqual(f.attempts,[1,2]);
    assert.deepEqual(f.events,['email',...(method==='app'?[]:['send-'+method]),
      'code-'+method,'verify-'+method,'code-'+method,'verify-'+method,'password','verified-password-step']);
  });
}
test('three rejected codes stop without password or automatic retry',async()=>{
  const f=fixture('app',undefined,undefined,'000000');
  await assert.rejects(f.run);
  assert.deepEqual(f.attempts,[1,2,3]);
  assert(!f.events.includes('password'));
});
test('limits, lockout, transport and method failures never ask for another code',async()=>{
  for(const error of [{status:429},{status:500},{code:'locked_out'},{retryAfter:50},
    {message:'Please provide a valid multi-factor authentication method.'},
    {message:'Challenge expired.'},{code:'ETIMEDOUT'}]){
    const f=fixture('app',undefined,undefined,'012345',Object.assign(wrongCode(),error));
    await assert.rejects(f.run);
    assert.deepEqual(f.attempts,[1]);
    assert(!f.events.includes('password'));
  }
});
for(const [primary,secondary,choice,expected] of [
  ['app',undefined,undefined,'app'],['app','email',undefined,'app'],
  ['email',undefined,undefined,'email'],['sms',undefined,undefined,'sms'],
  ['email','app','app','app'],['sms','app','app','app'],
  ['email','app','email','email'],['sms','app','sms','sms']
]){
  test([primary,secondary,choice].join('/')+' uses '+expected,async()=>{
    const f=fixture(primary,secondary,choice);
    await f.run();
    assert.deepEqual(f.events,['email',...(choice?['choose-'+primary]:[]),
      ...(expected==='app'?[]:['send-'+expected]),'code-'+expected,'verify-'+expected,'password','verified-password-step']);
  });
}
for(const [name,args,expected] of [
  ['unsupported primary',['unknown','app'],['email']],
  ['no arbitrary fallback',['email','app','sms'],['email','choose-email']],
  ['no blank selection',['sms','app',''],['email','choose-sms']],
  ['short code',['app',null,null,'12345'],['email','code-app']],
  ['non-digit code',['app',null,null,'12345x'],['email','code-app']],
  ['no recovery codes',['app',null,null,'recovery-code'],['email','code-app']],
  ['server rejected code',['app',null,null,'012345','reject'],['email','code-app','verify-app']],
  ['no new scope',['app',null,null,'012345','stale'],['email','code-app','verify-app']]
]){
  test(name+' stops without password or retry',async()=>{
    const f=fixture(...args);
    await assert.rejects(f.run);
    assert.deepEqual(f.events,expected);
  });
}
