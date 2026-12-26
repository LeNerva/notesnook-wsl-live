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

// The private volume can hold a reader digest and one independent approval.
function digestFile(dir:string,name:string) {
  const root=lstatSync(dir);
  if(!root.isDirectory()||root.uid!==process.getuid?.()||(root.mode&0o077))throw Error('Unsafe state directory');
  const file=join(dir,name);
  return {
    read(){
      const st=lstatSync(file,{throwIfNoEntry:false});
      if(!st)return;
      if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid?.()||(st.mode&0o077)||st.size!==64)
        throw Error('Unsafe digest');
      const hash=readFileSync(file,'utf8');
      if(!hex.test(hash))throw Error('Invalid digest');
      return hash;
    },
    save(hash:string){
      const temp=file+'.'+randomBytes(12).toString('hex');
      const options={mode:0o600,flag:'wx',flush:true};
      writeFileSync(temp,hash,options);
      try{renameSync(temp,file)}catch(error){unlinkSync(temp);throw error}
    },
    clear(){unlinkSync(file)}
  };
}

export type Access={owner?:string,reader?:string,keyDir?:string,approvalDir?:string};
export function accessControl({owner,reader,keyDir,approvalDir=keyDir}:Access) {
  const ownerHash=owner && digest(owner);
  const file=keyDir?digestFile(keyDir,'reader.sha256'):undefined;
  let readerHash=file?file.read():reader && digest(reader);
  if(readerHash && readerHash===ownerHash)throw Error('Invalid reader digest');
  const approval=approvalDir?digestFile(approvalDir,'approval.sha256'):undefined;
  let saved=approval?.read();
  function revokeApproval(){
    if(approval && saved)approval.clear();
    saved=undefined;
  }
  return {
    owner:(token:string|undefined)=>verifySecret(token,ownerHash),
    reader:(token:string|undefined)=>verifySecret(token,readerHash),
    configured:()=>!!readerHash,
    canRemember:!!approval,
    hasApproval:()=>!!saved,
    binding(origin:string,account:string){
      if(!account || typeof account!=='string' || (ownerHash && !readerHash))return;
      return digest(JSON.stringify(['search_notes+read_note/v1',origin,ownerHash,readerHash,account]));
    },
    approved:(binding:string|undefined)=>!!binding && saved===binding,
    remember(binding:string){
      if(!approval)throw Error('No approval storage');
      approval.save(binding);
      saved=binding;
    },
    revokeApproval,
    rotate(){
      if(!file)throw Error('Reader is externally managed');
      const value=randomBytes(32).toString('hex'),hash=digest(value);
      if(hash===ownerHash)throw Error('Key collision');
      revokeApproval();
      file.save(hash);
      readerHash=hash;
      return value;
    },
    revoke(){
      if(!file||!readerHash)throw Error('No managed reader');
      revokeApproval();
      file.clear();
      readerHash=undefined;
    }
  };
}
