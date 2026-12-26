// Only the subset of the pinned CommonJS packages used by this reader.
// Shape checks at runtime still gate untrusted protocol and account data.
export type Report=(stage:string,reason:string)=>void;
export type Ask=(kind:string,attempt?:number)=>Promise<string>;
export type Token={scope:string,access_token:string,refresh_token:string,t:number,expires_in:number};
export type Binding={userId:string,salt:string,legacyRevision?:number|null};
export type RecordV1=Binding & {token:Token,master:string};
export type SessionStore={load():RecordV1,save(record:RecordV1):void};
export type Profile={id:string,email:string,salt:string,revision?:number,
  pendingKeys?:unknown,dataEncryptionKey?:unknown,legacyDataEncryptionKey?:unknown};
export type Envelope={id:string,v:number,keyVersion?:number};
type Key={key:string,salt:string};
export type Crypto={
  hash(password:string,salt:string):Promise<string>;
  exportKey(password:string,salt:string):Promise<Key>;
  decrypt(key:Key,box:object,format:'text'):Promise<string>;
};
export type Storage={
  hash(p:string,email:string,opts?:{usesFallback?:boolean}):Promise<string|null>;
  deriveCryptoKey(params:{password:string,salt:string}):Promise<void>;
  deriveCryptoKeyFallback():never;
  getCryptoKey():Promise<string|undefined>;
  decrypt(key:Key,box:object):Promise<string>;
};
interface Database {
  host(opts:{API_HOST:string,AUTH_HOST:string}):void;
  setup(opts:{storage:Storage}):void;
  kv():object;
  sync():never;
  reset():never;
  eventManager:{subscribe(event:string,callback:()=>void):void};
  syncer:{
    start():never;
    sync:{send():never,uploadAttachments():never};
    devices:{get():Promise<string|undefined>,register():Promise<void>};
  };
  tokenManager:{
    getToken(renew:boolean):Promise<Token|undefined>;
    getAccessToken(scopes:string[]):Promise<string|undefined>;
    revokeToken():Promise<void>;
  };
  mfa:{sendCode(method:string):Promise<void>};
  user:{
    authenticateEmail(email:string):Promise<{primaryMethod:string,secondaryMethod?:string}|undefined>;
    authenticateMultiFactorCode(value:string,method:string):Promise<unknown>;
    authenticatePassword(email:string,password:string):Promise<unknown>;
    resolvePendingKeys():never;
    resetUser():never;
    getUser():Promise<Profile|undefined>;
    fetchUser():Promise<Profile|undefined>;
    getDataEncryptionKeys():Promise<{key:Key,version:number}[]|undefined>;
  };
}
export interface Core {
  CURRENT_DATABASE_VERSION:number;
  Database:new()=>Database;
  EVENTS:{userLoggedOut:string,userSessionExpired:string};
  getContentFromData(type:'tiptap',html:string):Promise<{toTXT():string}>;
}
export interface Hub {
  on(method:'SendItems',fn:(chunk:{items:Envelope[],type:string})=>Promise<boolean>):void;
  on(method:string,fn:(data:unknown)=>unknown):void;
  start():Promise<void>;
  invoke(method:'RequestFetchV4',device:string):Promise<{synced?:boolean}>;
  stop():Promise<void>;
  serverTimeoutInMilliseconds:number;
}
interface Builder {
  withUrl(url:string,options:{skipNegotiation:boolean,transport:number,logger:number,
    accessTokenFactory:()=>Promise<string>}):Builder;
  configureLogging(level:number):Builder;
  build():Hub;
}
export interface SignalR {
  HubConnectionBuilder:new()=>Builder;
  HttpTransportType:{WebSockets:number};
  LogLevel:{None:number};
}
