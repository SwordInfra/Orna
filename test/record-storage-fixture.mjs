// Test-only projection of mutable book fixtures onto the real persistent keys.
// Tests retain direct fixture access, but application reads/writes are checked.
import {findTrackedRecord} from '../src/core.mjs';
import assert from 'node:assert/strict';
import {BOOK_INDEX,BOOK_PREFIX,bookKey,identity} from '../src/record-store.mjs';
export function fixtureStorage(data,{onRead=()=>{},onWrite=()=>{}}={}){
  return {
    async findTracked(url){
      const match=findTrackedRecord(data.books||[],url);
      if(!match)return;
      const key=bookKey(match.id);
      const book=(await this.get(key))[key];
      assert.equal(book.id,match.id);
      return book;
    },
    async enroll(url,prepare){
      const existing=await this.findTracked(url);
      const {book,shelves}=prepare(existing,structuredClone(data.shelves||[]));
      if(!existing||shelves)await this.set({[bookKey(book.id)]:book,...(shelves?{shelves}:{})});
      return {book,added:!existing};
    },
    get:async keys=>{
      if(keys===null){
        const {books=[],...rest}=data;
        onRead([BOOK_INDEX,...Object.keys(rest),...books.map(b=>bookKey(b.id))]);
        return structuredClone({...rest,[BOOK_INDEX]:books.map(identity),...Object.fromEntries(books.map(b=>[bookKey(b.id),b]))});
      }
      keys=Array.isArray(keys)?keys:[keys];
      assert.ok(!keys.includes('books'),'obsolete array storage read');
      onRead(keys);
      return Object.fromEntries(keys.map(key=>[key,structuredClone(key===BOOK_INDEX?(data.books||[]).map(identity):key.startsWith(BOOK_PREFIX)?data.books?.find(b=>bookKey(b.id)===key):data[key])]));
    },
    set:async patch=>{
      assert.ok(!Object.hasOwn(patch,'books'),'obsolete array storage write');
      onWrite(Object.keys(patch));
      const books=new Map((data.books||[]).map(b=>[b.id,b]));
      let changed=false;
      for(const [key,value] of Object.entries(patch)){
        if(key.startsWith(BOOK_PREFIX)){
          changed=true;
          if(value)books.set(value.id,structuredClone(value));else books.delete(key.slice(BOOK_PREFIX.length));
        }else if(key!==BOOK_INDEX)data[key]=structuredClone(value);
      }
      if(changed||BOOK_INDEX in patch)data.books=BOOK_INDEX in patch?patch[BOOK_INDEX].map(e=>books.get(e.id)).filter(Boolean):[...books.values()];
    },
    remove:async keys=>{for(const key of Array.isArray(keys)?keys:[keys]){
      if(key.startsWith(BOOK_PREFIX))data.books=(data.books||[]).filter(b=>bookKey(b.id)!==key);
      else delete data[key];
    }}
  };
}
