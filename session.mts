// Local WSL helper only. No secret data in arguments, environment or diagnostics.
import {randomBytes,randomUUID} from 'node:crypto';
import {lstatSync,openSync,closeSync,readFileSync,writeFileSync,fsyncSync,
        constants,renameSync,unlinkSync,linkSync,readSync,writeSync} from 'node:fs';
import {join} from 'node:path';
import {check} from './mirror.mts';
import type {Report,RecordV1} from './core-adapter.mts';

const limit=65536;
function dpapi(input:Buffer,wrap:boolean) {
  // Only the explicit Windows launcher owns these anonymous pipes. No MCP transport.
  const request=Buffer.from((wrap?'seal ':'open ')+input.toString('base64')+'\n');
  let sent=0;
  while(sent<request.length) {
    const n=writeSync(Number(process.argv[7]),request,sent,request.length-sent);
    check(n>0);sent+=n;
  }
  request.fill(0);
  const reply=Buffer.alloc(2*limit);
  let size=0;
  do {
    const n=readSync(Number(process.argv[6]),reply,size,reply.length-size,null);
    check(n>0);size+=n;
  } while(reply[size-1]!==10);
  const encoded=reply.toString('ascii',0,size).trim();
  reply.fill(0);
  const out=Buffer.from(encoded,'base64');
  check(out.length>0 && out.length<=limit && out.toString('base64')===encoded);
  return out;
}

export function sessionStore(directory:string,report:Report=()=>{}) {
  report('storage','directory');
  const root=lstatSync(directory);
  check(root.isDirectory() && root.uid===process.getuid?.() && !(root.mode&0o077));
  const path=join(directory,'.notesnook-session.dpapi');
  function inspect() {
    const st=lstatSync(path,{throwIfNoEntry:false});
    if(st) check(st.isFile() && st.nlink===1 && st.uid===process.getuid?.() &&
                 (st.mode&0o777)===0o600 && st.size>0 && st.size<=limit);
    return st;
  }
  let current:ReturnType<typeof inspect>;
  return {
    prepare() {
      report('storage','existing');
      check(!inspect());
      // Exercise multi-buffer Windows pipe transfers before any sign-in.
      report('storage','preflight');
      const sample=randomBytes(16384);
      check(dpapi(dpapi(sample,true),false).equals(sample));
    },
    load():RecordV1 {
      report('storage','read');
      current=inspect();
      check(current);
      const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
      let plain;
      try {
        report('storage','unlock');
        plain=dpapi(readFileSync(fd),false);
        const record=JSON.parse(plain.toString('utf8'));
        check(record.version===1);
        return record;
      } finally { closeSync(fd);plain?.fill(0); }
    },
    save({token,master,userId,salt,legacyRevision}:RecordV1) {
      report('storage','size');
      const {access_token,refresh_token,scope,t,expires_in}=token;
      const plain=Buffer.from(JSON.stringify({version:1,userId,salt,master,legacyRevision,
        token:{access_token,refresh_token,scope,t,expires_in}}));
      let sealed;
      try {
        check(plain.length<limit/2);
        report('storage','seal');
        sealed=dpapi(plain,true);
      }
      finally { plain.fill(0); }
      report('storage','write');
      const tmp=path+'.'+randomUUID();
      const fd=openSync(tmp,'wx',0o600);
      try {
        try { writeFileSync(fd,sealed);fsyncSync(fd); } finally { closeSync(fd); }
        if(current) {
          check(inspect()?.ino===current.ino);
          renameSync(tmp,path);
        } else linkSync(tmp,path); // First enrollment cannot replace a saved account.
      } finally {
        try { unlinkSync(tmp); } catch(e) { if((e as NodeJS.ErrnoException).code!=='ENOENT') throw e; }
      }
      current=inspect();
    }
  };
}
