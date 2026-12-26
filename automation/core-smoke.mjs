// Exercise pinned Core under network isolation. All accounts and HTTP responses are synthetic.
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {strict as assert} from 'node:assert';
import {pathToFileURL} from 'node:url';

const source=readFileSync('client.mts','utf8');
const req=createRequire(process.cwd()+'/vendor/notesnook/packages/core/package.json');
globalThis.fetch=async()=>{throw Error('Unexpected HTTP request')};
const core=req('./dist/cjs/index.js');
const db=new core.Database();
const schema=source.match(/core\.CURRENT_DATABASE_VERSION === ([0-9.]+)/);
assert(schema);
assert.equal(core.CURRENT_DATABASE_VERSION,Number(schema[1]));
for(const match of source.matchAll(/await db\.user\.(\w+)\(/g)){
  assert.equal(typeof db.user[match[1]],'function','Missing Core user method '+match[1]);
}
const conversion=source.match(/await core\.(\w+)\('tiptap',html\)\)\.(\w+)\(\)/);
assert(conversion,'Unexpected plain text adapter shape');
const text=(await core[conversion[1]]('tiptap','<p>offline-fixture</p>'))[conversion[2]]();
assert.match(await text,/offline-fixture/);
console.log('Core schema, user methods and text conversion verified');

const {newClient,restrictHttp}=await import(pathToFileURL(process.cwd()+'/client.mts'));
const {NNCrypto}=req('../crypto/dist/index.js');
const crypto=new NNCrypto();
const master=await crypto.exportKey('fixture-password');
const profile={id:'fixture',email:'fixture@example.invalid',salt:master.salt,revision:3};
let registrations=0,rotations=0;
globalThis.fetch=async (url,init)=>{
  const route=new URL(url).pathname;
  if(route==='/users')return Response.json(profile);
  if(route==='/devices'){registrations++;return Response.json({})}
  if(route==='/connect/token'){
    const grant=new URLSearchParams(init.body).get('grant_type');
    const token={access_token:'fixture-only',expires_in:3600};
    if(grant==='email')return Response.json({...token,scope:'auth:grant_types:mfa_password'});
    if(grant==='refresh_token')rotations++;
    if(grant==='refresh_token'||grant==='mfa_password')
      return Response.json({...token,refresh_token:'fixture-'+rotations,scope:'notesnook.sync offline_access IdentityServerApi'});
  }
  throw Error('Unexpected fixture request');
};
restrictHttp();
for(const wrapped of [false,true]){
  if(wrapped)profile.dataEncryptionKey=await crypto.encrypt(master,
    JSON.stringify(await crypto.exportKey('fixture-key')),'text','base64');
  let saved;
  const store={save:value=>{saved=structuredClone(value)},load:()=>saved};
  const first=newClient(core,crypto,{});
  await first.login(async kind=>kind==='email'?profile.email:'fixture-password',store);
  await first.close();
  assert.equal(saved.master,master.key);
  const before=saved.token.refresh_token;
  saved.token.t=1;
  const resumed=newClient(core,crypto,{});
  await resumed.resume(store);
  assert.notEqual(saved.token.refresh_token,before);
  await resumed.close();
}
assert.equal(registrations,4);
assert.equal(rotations,2);
console.log('Native crypto and both key layouts verified with simulated login, refresh and resume');
process.exit(0);
