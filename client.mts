// Dedicated process. Do not import this module into a shared Core application.
import {check,Mirror,type Accept,type Row} from './mirror.mts';
import type {Ask,Binding,Core,Crypto,Envelope,Hub,Profile,Report,SessionStore,SignalR,Storage,Token} from './core-adapter.mts';

const AUTH = 'https://auth.streetwriters.co';
const API = 'https://api.notesnook.com';
const SYNC = API+'/hubs/sync/v2';

export function allowedRequest(input:string,init:RequestInit) {
  const url = new URL(input);
  if (url.username || url.password || url.hash) return false;
  const route = url.href;
  if (init.method === 'GET') return route === API+'/users';
  if (init.method !== 'POST') return false;
  if (route === AUTH+'/connect/token') {
    const body = new URLSearchParams(typeof init.body==='string'?init.body: init.body instanceof URLSearchParams?init.body:'');
    return body.get('client_id') === 'notesnook' &&
      ['email','mfa','mfa_password','refresh_token'].includes(body.get('grant_type')??'');
  }
  if (route === AUTH+'/mfa/send')
    return ['email','sms'].includes(new URLSearchParams(typeof init.body==='string'?init.body: init.body instanceof URLSearchParams?init.body:'').get('type')??'');
  if (route === AUTH+'/account/logout') return !init.body;
  return url.origin === API && url.pathname === '/devices' &&
    /^\?deviceId=[a-f0-9]{24}$/.test(url.search) && !init.body;
}

// Report only fixed labels. Never forward response text, URLs, headers or errors.
function transportIssue(value:unknown) {
  const error=value as {cause?:{code?:string},name?:string};
  const code = error?.cause?.code;
  if (['EAI_AGAIN','ENOTFOUND'].includes(code??'')) return 'dns';
  if (code === 'UND_ERR_CONNECT_TIMEOUT') return 'connecttimeout';
  if (code === 'UND_ERR_HEADERS_TIMEOUT') return 'headertimeout';
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') return 'deadline';
  if (code === 'ETIMEDOUT') return 'timeout';
  if (typeof code === 'string' && /^(CERT_|ERR_TLS_|ERR_SSL_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_)/.test(code))
    return 'tls';
  return 'transport';
}

export function restrictHttp(report:Report=()=>{}) {
  const send = globalThis.fetch;
  globalThis.fetch = async (input,init={})=>{
    if (typeof input !== 'string' || !allowedRequest(input,init)) {
      report('policy','blocked');
      check(false);
    }
    const stage = input === AUTH+'/connect/token' ? 'token' :
      input === AUTH+'/mfa/send' ? 'delivery' :
      input === API+'/users' ? 'profile' :
      input.startsWith(API+'/devices?') ? 'device' : 'logout';
    report(stage,'waiting');
    let response;
    try { response = await send(input,{...init,redirect:'error'}); }
    catch (error) { report(stage,transportIssue(error)); throw error; }
    report(stage, response.ok ? 'returned' :
      response.status === 429 ? 'limited' :
      response.status >= 500 ? 'upstream' :
      [400,401,403].includes(response.status) ? 'rejected' : 'http');
    return response;
  };
}

// SignalR receives a new connection per refresh. No generic method forwarding.
export async function pull({hub,device,decode,accept}:{hub:Hub,device:string,decode:(item:Envelope)=>Promise<Row>,accept:Accept}) {
  let active = false, failed = false;
  const skipped = new Set(['settingitem','attachment','notebook','shortcut','reminder',
    'relation','tag','color','vault','inboxitemhistory']);
  hub.on('SendItems',async chunk=>{
    try {
      check(active && !failed && Array.isArray(chunk?.items) && typeof chunk.type === 'string');
      if (skipped.has(chunk.type)) return true;
      check(chunk.type === 'note' || chunk.type === 'content');
      for (const envelope of chunk.items) {
        check(envelope && typeof envelope.id === 'string' &&
              typeof envelope.v === 'number' && envelope.v <= 6.1);
        const row = await decode(envelope);
        check(active && row?.id === envelope.id);
        accept(chunk.type,row);
      }
      return true;
    } catch { failed = true; return false; }
  });
  // Core would persist pending items before ACK. This reader cannot import them.
  // Abort even if a server unexpectedly reports success after our rejection.
  hub.on('SendInboxItems',items=>{
    if (!active || failed || !Array.isArray(items) || items.length !== 0) {
      failed = true;
      return false;
    }
    return true;
  });
  for (const method of ['SendMonographs','SendVaultKey'])
    hub.on(method,()=>active && !failed);
  hub.on('PushCompletedV2',()=>{});
  try {
    await hub.start();
    active = true;
    const result = await hub.invoke('RequestFetchV4',device);
    check(result?.synced === true && !failed);
    return true;
  } finally {
    active = false;
    await hub.stop();
  }
}

export function newClient(core:Core,crypto:Crypto,signalR:SignalR,report:Report=()=>{}) {
  check(core.CURRENT_DATABASE_VERSION === 6.1);
  const db = new core.Database();
  db.host({API_HOST:API,AUTH_HOST:AUTH});
  // Core's managers capture the kv accessor during construction. Keep the object
  // identity. This private process never calls Database.init or Database.sync.
  const kv = new Map<string,unknown>();
  let master:string|undefined, authorized = false, blocked = false, device:string|undefined;
  let passwordExchange:Promise<unknown>|undefined, shutdown:Promise<boolean>|undefined;
  const isSync = (token:unknown):token is Token => !!token && typeof token==='object' &&
    'scope' in token && typeof token.scope==='string' && token.scope.split(' ').includes('notesnook.sync');
  let saved:Binding|undefined, store:SessionStore|undefined;
  function reusable(token:unknown):asserts token is Token {
    report('storage','access');
    check(isSync(token) && typeof token.access_token==='string' && token.access_token);
    report('storage','refresh');
    check(token.scope.split(' ').includes('offline_access') &&
          typeof token.refresh_token==='string' && token.refresh_token);
    report('storage','lifetime');
    check(Number.isSafeInteger(token.t) && token.t>0 &&
          Number.isSafeInteger(token.expires_in) && token.expires_in>0);
  }
  function persist(token:unknown) {
    try {
      reusable(token);
      check(store && master && saved);
      store.save({...saved,master,token});
    } catch {
      blocked=true;
      throw new Error('Session storage unavailable');
    }
  }
  const deny = ()=>{throw new Error('Disabled');};
  const memory = db.kv();
  check(memory === db.kv());
  Object.assign(memory,{
    read:async (k:string)=>kv.get(k),
    write:async(k:string,v:unknown)=>{
      // Core restores its MFA token if profile, registration or key setup fails.
      // In this single-use client, keep the issued session solely for revocation.
      if (k === 'token' && !authorized && isSync(kv.get(k)) &&
          v && typeof v==='object' && 'scope' in v && v.scope === 'auth:grant_types:mfa_password') {
        blocked = true;
        return;
      }
      if(k==='token' && saved) {
        check(!blocked);
        persist(v);
      }
      kv.set(k,v);
      // If shutdown raced the password response, stop before registration.
      if (k === 'token' && isSync(v) && passwordExchange && blocked) deny();
    },
    delete:async (k:string)=>{kv.delete(k);},
    writeUser:async (u:Profile)=>{check(u?.id && !u.pendingKeys);kv.set('user',u);}
  });
  const storage:Storage = {
    // Public application salt in apps/web/src/interfaces/storage.ts, v3.4.15.
    hash:async(p,email,opts)=>opts?.usesFallback ? null :
      crypto.hash(p,'oVzKtazBo7d8sb7TBvY9jw'+email),
    deriveCryptoKey:async({password,salt})=>{
      check(password && salt);
      master = (await crypto.exportKey(password,salt)).key;
    },
    deriveCryptoKeyFallback:deny,
    getCryptoKey:async()=>master,
    decrypt:async(key,box)=>crypto.decrypt(key,{...box,format:'base64'},'text')
  };
  db.setup({storage});
  db.sync = deny;
  db.syncer.start = deny;
  db.syncer.sync.send = deny;
  db.syncer.sync.uploadAttachments = deny;
  db.user.resolvePendingKeys = deny;
  db.user.resetUser = deny;
  db.reset = deny;
  for (const ev of [core.EVENTS.userLoggedOut,core.EVENTS.userSessionExpired])
    db.eventManager.subscribe(ev,()=>{blocked=true;});

  const encryptionKeys=async()=>await db.user.getDataEncryptionKeys();
  // Core uses the master key directly for older profiles. Only enroll that
  // layout explicitly. Existing records without legacyRevision require a DEK.
  async function verifySessionKeys(user:Profile,binding:Binding) {
    report('storage','binding');
    check(!blocked && user?.id===binding.userId && user.salt===binding.salt && !user.pendingKeys);
    const direct=binding.legacyRevision!==undefined;
    if(direct) {
      check(user.dataEncryptionKey==null && user.legacyDataEncryptionKey==null &&
            (user.revision??null)===binding.legacyRevision &&
            (binding.legacyRevision===null || Number.isSafeInteger(binding.legacyRevision)));
    } else check(user.dataEncryptionKey);
    if(user.revision!==undefined) kv.set('masterKeyRevision',user.revision);
    report('storage','keys');
    const keys=await encryptionKeys();
    check(!blocked && keys?.length && keys.every(entry=>entry?.key?.key));
    if(direct) check(keys.length===1 && keys[0].version===0 &&
      keys[0].key.key===master && keys[0].key.salt===binding.salt);
    else check(keys.some(entry=>entry.version===1));
  }
  const refresh = async (accept:Accept)=>{
    check(authorized && !blocked && device && device === await db.syncer.devices.get());
    const keys = await encryptionKeys();
    check(keys?.length);
    const decode = async (envelope:Envelope):Promise<Row>=>{
      const version = envelope.keyVersion ?? 0;
      const entry = keys.find(x=>x.version === version);
      check(entry?.key);
      return JSON.parse(await storage.decrypt(entry.key,envelope));
    };
    const hub = new signalR.HubConnectionBuilder()
      .withUrl(SYNC,{skipNegotiation:true,transport:signalR.HttpTransportType.WebSockets,
        logger:signalR.LogLevel.None, accessTokenFactory:async()=>{
          const access = await db.tokenManager.getAccessToken(['notesnook.sync']);
          check(access && authorized && !blocked);
          return access;
        }})
      .configureLogging(signalR.LogLevel.None).build();
    hub.serverTimeoutInMilliseconds = 60000;
    try {
      await pull({hub,device,decode,accept});
      check(!blocked && authorized);
      return true;
    } catch { blocked = true; throw new Error('Fetch failed'); }
  };
  const mirror = new Mirror(refresh,async html=>(await core.getContentFromData('tiptap',html)).toTXT());
  return {
    async login(ask:Ask,remember?:SessionStore) {
      check(!authorized && !blocked);
      const email = (await ask('email')).trim().toLowerCase();
      report('email','local');
      const details = await db.user.authenticateEmail(email);
      report('challenge','local');
      const scope = (await db.tokenManager.getToken(false))?.scope;
      if (scope === 'auth:grant_types:mfa') {
        const primary = details?.primaryMethod;
        if (!primary || !['app','sms','email'].includes(primary)) {
          report('challenge','method');
          check(false);
        }
        let method = primary;
        // Only offer a switch to an explicitly enrolled authenticator app.
        if (primary !== 'app' && details?.secondaryMethod === 'app') {
          method = await ask('choose-' + primary);
          check(method === primary || method === 'app');
        }
        if (method !== 'app') await db.mfa.sendCode(method);
        // Keep this challenge and method. Never replay a code or request a new delivery.
        const activeChallenge=async()=>{
          const token=await db.tokenManager.getToken(false);
          return !blocked && token?.scope==='auth:grant_types:mfa' &&
            !(Number.isFinite(token.t) && Number.isFinite(token.expires_in) &&
              Date.now()>=token.t+token.expires_in*1000);
        };
        for(let attempt=1; ; attempt++) {
          const code=await ask('code-'+method,attempt);
          check(typeof code==='string' && /^[0-9]{6}$/.test(code));
          if(!await activeChallenge()) {
            report('challenge','expired');
            check(false);
          }
          try {
            await db.user.authenticateMultiFactorCode(code,method);
            break;
          } catch(value) {
            const error=value as {status?:number,retryAfter?:unknown,code?:string,message?:string};
            // The server also uses invalid_mfa for unsupported methods and recovery.
            // Retry only the explicit incorrect-code response from the grant service.
            if(error?.status!==400 || error.retryAfter!=null ||
               !['invalid_mfa','invalid_grant'].includes(error.code??'') ||
               error.message!=='Please provide a valid multi-factor authentication code.') throw error;
            if(attempt>=3) {
              report('challenge','attempts');
              throw error;
            }
            if(!await activeChallenge()) {
              report('challenge','expired');
              throw error;
            }
          }
        }
      }
      if ((await db.tokenManager.getToken(false))?.scope !== 'auth:grant_types:mfa_password') {
        report('challenge','scope');
        check(false);
      }
      // A normal new Core login registers its OWN sync device.
      const password = await ask('password');
      report('password','local');
      check(!blocked);
      passwordExchange = db.user.authenticatePassword(email,password);
      try { await passwordExchange; }
      finally { passwordExchange = undefined; }
      check(!blocked);
      const user = await db.user.getUser();
      device = await db.syncer.devices.get();
      check(user?.email?.toLowerCase() === email && device && master && !blocked);
      if(remember) {
        report('storage','binding');
        check([user.id,user.salt,master].every(x=>typeof x==='string' && x.length));
        const binding:Binding={userId:user.id,salt:user.salt};
        if(user.dataEncryptionKey==null) binding.legacyRevision=user.revision??null;
        await verifySessionKeys(user,binding);
        store=remember;
        saved=binding;
        try { persist(kv.get('token')); }
        catch(e) { saved=undefined; throw e; }
      }
      authorized = true;
      // Bind gateway permissions to the authenticated account, never the typed email.
      return user.id;
    },
    async resume(storage:SessionStore) {
      check(!authorized && !blocked && !saved && !kv.size);
      report('storage','local');
      const record=storage.load();
      reusable(record.token);
      report('storage','binding');
      check([record.userId,record.salt,record.master].every(x=>typeof x==='string' && x.length));
      master=record.master;
      saved={userId:record.userId,salt:record.salt,legacyRevision:record.legacyRevision};
      store=storage;
      kv.set('token',record.token);
      // Core refreshes expired tokens. Its KV writes persist any rotation.
      report('profile','local');
      const user=await db.user.fetchUser();
      check(user);
      await verifySessionKeys(user,saved);
      // A previously used device only gets deltas. Our new mirror starts empty.
      report('device','local');
      await db.syncer.devices.register();
      device=await db.syncer.devices.get();
      check(device && !blocked);
      authorized = true;
    },
    async call(name:string,args:unknown) {
      check(authorized && !blocked);
      return mirror.call(name,args);
    },
    close() {
      // Multiple shutdown signals share one result and at most one logout.
      if (shutdown) return shutdown;
      authorized = false;
      blocked = true;
      mirror.clear();
      shutdown = (async()=>{
        try {
          // The worker still bounds total shutdown time. Do not wait on a prompt.
          if (passwordExchange) await passwordExchange.catch(()=>{});
          if (saved || !isSync(kv.get('token'))) return false;
          await db.tokenManager.revokeToken();
          return true;
        } finally {
          kv.clear();
          master = undefined;
          saved = store = undefined;
          device = undefined;
        }
      })();
      return shutdown;
    }
  };
}
