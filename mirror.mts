// No external modules. A complete fetch is the visibility boundary.
import {createHash} from 'node:crypto';

export function check(ok:unknown): asserts ok {
  if (!ok) throw new Error('Operation unavailable');
}
const idOK = (x:unknown):x is string => typeof x === 'string' && x.length > 0 && x.length <= 256;
const offsetOK = (x:unknown):x is number => typeof x==='number' && Number.isSafeInteger(x) && x >= 0;
const hash = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32);
export type ToolArgs={query?:string,id?:string,offset?:number};
export type Row={id:string,deleted?:boolean,dateDeleted?:unknown,type?:string,localOnly?:boolean,
  conflicted?:boolean,locked?:boolean,contentId?:string,title?:string,expiryDate?:{value?:number},
  archived?:boolean,dateModified?:unknown,noteId?:string,data?:string};
export type Accept=(kind:'note'|'content',row:Row)=>void;
type Note={contentId:string,title:string,modified:unknown,archived:boolean,expiry?:number};
type Content={noteId:string,html:string,modified:unknown};

export function validate(name:string, input:unknown): asserts input is ToolArgs {
  check(input && typeof input === 'object' && !Array.isArray(input));
  const a=input as Record<string,unknown>;
  if (name === 'search_notes') {
    check(Object.keys(a).every(k=>['query','offset'].includes(k)));
    check(typeof a.query === 'string' && a.query.trim() && a.query.length <= 200);
  } else {
    check(name === 'read_note' && Object.keys(a).every(k=>['id','offset'].includes(k)));
    check(typeof a.id === 'string' && /^[0-9a-f]{32}$/.test(a.id));
  }
  check(a.offset === undefined || offsetOK(a.offset));
}

function normalize(kind:'note'|'content', row:Row): Note|Content|null {
  check(idOK(row?.id));
  // A later tombstone, trash, conflict or lock must also hide the old record.
  if (row.deleted || row.dateDeleted != null || row.type === 'trash' ||
      row.localOnly || row.conflicted || row.locked) return null;
  if (kind === 'note') {
    if (row.type !== 'note' || !idOK(row.contentId) || typeof row.title !== 'string') return null;
    const expiry = row.expiryDate?.value;
    if (expiry != null && !offsetOK(expiry)) return null;
    return {title:row.title, contentId:row.contentId, archived:!!row.archived,
            modified:row.dateModified, expiry};
  }
  if (!idOK(row.noteId) || row.type !== 'tiptap' ||
      row.locked !== false || typeof row.data !== 'string') return null;
  return {noteId:row.noteId, html:row.data, modified:row.dateModified};
}

export class Mirror {
  #notes = new Map<string,Note>();
  #content = new Map<string,Content>();
  #searchText = new Map<string,string>();
  #chars = 0;
  #failed = false;
  #busy = false;
  private readonly fetch:(accept:Accept)=>Promise<boolean>;
  private readonly plainText:(html:string)=>Promise<string>;
  constructor(fetch:Mirror['fetch'], plainText:Mirror['plainText']) {
    this.fetch = fetch;
    this.plainText = plainText;
  }
  clear() {
    this.#failed = true;
    this.#notes.clear();
    this.#content.clear();
    this.#searchText.clear();
    this.#chars=0;
  }
  #invalidate(id:string) {
    this.#chars-=this.#searchText.get(id)?.length ?? 0;
    this.#searchText.delete(id);
  }
  async #refresh() {
    const notes = new Map(this.#notes), content = new Map(this.#content);
    try {
      const completed = await this.fetch((kind,row)=>{
        check(kind === 'note' || kind === 'content');
        const record = normalize(kind,row);
        // Drop derived text even when an edit reuses the modification time.
        if(kind==='content') {
          this.#invalidate(row.id);
          if(record && 'html' in record) content.set(row.id,record);
          else content.delete(row.id);
        } else {
          const old=notes.get(row.id);
          if(old)this.#invalidate(old.contentId);
          if(record && 'title' in record) notes.set(row.id,record);
          else notes.delete(row.id);
        }
      });
      check(completed === true && !this.#failed);
      this.#notes = notes;
      this.#content = content;
    } catch {
      // A server may have already acknowledged part of the delta.
      this.clear();
      throw new Error('Incomplete sync');
    }
  }
  async call(name:string,args:unknown) {
    validate(name,args);
    check(!this.#failed && !this.#busy);
    this.#busy = true;
    try {
      await this.#refresh();
      const offset = args.offset ?? 0;
      const q = args.query?.toLowerCase();
      const matches = [];
      let count = 0;
      const asOf = new Date().toISOString();
      for (const [key,n] of this.#notes) {
        const c = this.#content.get(n.contentId);
        if (!c || c.noteId !== key || (n.expiry != null && n.expiry <= Date.now())) continue;
        const revision=()=>hash([key,n.contentId,n.title,n.modified,c.modified,c.html]);
        if (name === 'read_note') {
          if(revision()!==args.id) continue;
          const text=await this.plainText(c.html);
          check(typeof text === 'string' && !this.#failed);
          const points = Array.from(text);
          check(offset <= points.length);
          return {title:n.title.slice(0,512),archived:n.archived,
                  text:points.slice(offset,offset+4000).join(''),
                  nextOffset:offset+4000 < points.length ? offset+4000 : null,asOf};
        }
        check(q);
        if (!n.title.toLowerCase().includes(q)) {
          let lower=this.#searchText.get(n.contentId);
          if(lower===undefined) {
            const text=await this.plainText(c.html);
            check(typeof text==='string' && !this.#failed);
            lower=text.toLowerCase();
            // Bound additional in-memory text to 8 million UTF-16 code units.
            if(this.#chars+lower.length<=8_000_000 && this.#searchText.size<50000) {
              this.#searchText.set(n.contentId,lower);
              this.#chars+=lower.length;
            }
          }
          if(!lower.includes(q)) continue;
        }
        if (count++ < offset) continue;
        if (matches.length === 20) return {matches,nextOffset:offset+20,asOf};
        matches.push({id:revision(),title:n.title.slice(0,512),archived:n.archived});
      }
      check(name === 'search_notes');
      return {matches,nextOffset:null,asOf};
    } finally { this.#busy = false; }
  }
}
