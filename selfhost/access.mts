// Hosted reader credentials are separate from the owner and the Notesnook session.
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {lstatSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

export const desktopOrigin='http://127.0.0.1:8787';
const hex=/^[0-9a-f]{64}$/;
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');

export function localPeer(address:string|undefined,headers:object) {
  // Docker bridges, private LANs and reverse proxies are not loopback.
  return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(address??'') &&
    !Object.keys(headers).some(h=>/^(forwarded$|via$|x-forwarded|x-real-ip$|cf-connecting-ip$)/i.test(h));
}

export function credential(headers:NodeJS.Dict<string[]>,query?:string) {
  const bearer=headers.authorization,api=headers['x-api-key'];
  if(Number(!!bearer)+Number(!!api)+Number(query!==undefined)!==1)return;
  if(bearer)return bearer.length===1?/^Bearer ([0-9a-f]{64})$/i.exec(bearer[0])?.[1]:undefined;
  return api ? (api.length===1?api[0]:undefined) : query;
}

function verifySecret(actual:string|undefined,expectedHash:string|undefined) {
  return typeof actual==='string' && hex.test(actual) && !!expectedHash &&
    timingSafeEqual(Buffer.from(digest(actual)),Buffer.from(expectedHash));
}

export type Access={owner?:string,reader?:string,keyDir?:string};
export function accessControl({owner,reader,keyDir}:Access) {
  const ownerHash=owner && digest(owner);
  let readerHash=reader && digest(reader);
  const file=keyDir && join(keyDir,'reader.sha256');
  if(file && keyDir) {
    const root=lstatSync(keyDir);
    if(!root.isDirectory()||root.uid!==process.getuid?.()||(root.mode&0o077))throw Error('Unsafe key directory');
    const st=lstatSync(file,{throwIfNoEntry:false});
    if(st) {
      if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid?.()||(st.mode&0o077)||st.size!==64)
        throw Error('Unsafe reader digest');
      readerHash=readFileSync(file,'utf8');
      if(!hex.test(readerHash)||readerHash===ownerHash)throw Error('Invalid reader digest');
    }
  }
  return {
    owner:(token:string|undefined)=>verifySecret(token,ownerHash),
    reader:(token:string|undefined)=>verifySecret(token,readerHash),
    configured:()=>!!readerHash,
    rotate(){
      if(!file)throw Error('Reader is externally managed');
      const value=randomBytes(32).toString('hex'),hash=digest(value);
      if(hash===ownerHash)throw Error('Key collision');
      const temp=file+'.'+randomBytes(12).toString('hex');
      const options={mode:0o600,flag:'wx',flush:true};
      writeFileSync(temp,hash,options);
      renameSync(temp,file);
      readerHash=hash;
      return value;
    },
    revoke(){
      if(!file||!readerHash)throw Error('No managed reader');
      unlinkSync(file);
      readerHash=undefined;
    }
  };
}
