import assert from 'node:assert/strict';
import test from 'node:test';
import {lastReview,LastReviewWriter,readLastReview,reviewDestination,type LastReview} from '../lib/last-review';
const hint:LastReview={schema_version:'mvp.last-review.v1',board_id:'b',board_revision_id:'historic',paper_id:'😀paper',field_id:'field'};
const response=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});

test('navigation metadata contains only bounded identifiers and exact version',()=>{
  assert.deepEqual(lastReview(hint),hint);
  for(const invalid of [null,[],{}, {...hint,draft:'private text'}, {...hint,field_id:''}, {...hint,paper_id:'x'.repeat(1001)}, {...hint,schema_version:'future'}])assert.equal(lastReview(invalid),null);
  assert.deepEqual(reviewDestination('owned',hint),{page:'compare',workspace:'owned',board:'b',revision:'historic',paper:'😀paper',field:'field'});
});

test('missing metadata is optional; malformed persisted metadata is reported',async()=>{
  const original=globalThis.fetch;
  try{
    globalThis.fetch=async url=>String(url).endsWith('/session')?response({csrf_token:'test'}):response({version:0,data:{}});
    assert.equal(await readLastReview('owned'),null);
    globalThis.fetch=async()=>response({version:1,data:{...hint,draft:'no'}});
    await assert.rejects(readLastReview('owned'),/invalid/);
  }finally{globalThis.fetch=original;}
});

test('superseded in-tab reads cannot publish an older successful selection',async()=>{
  const original=globalThis.fetch;let release!:(value:Response)=>void,reading!:(value:void)=>void;
  const began=new Promise<void>(resolve=>{reading=resolve;}),writes:unknown[]=[];let gets=0;
  globalThis.fetch=async(url,options)=>{
    if(String(url).endsWith('/session'))return response({csrf_token:'test'});
    if(options?.method==='PUT'){writes.push(JSON.parse(String(options.body)).data);return response({version:1});}
    if(++gets===1){reading();return new Promise(resolve=>{release=resolve;});}
    return response({version:0,data:{}});
  };
  try{
    const writer=new LastReviewWriter(),old=writer.save('owned',hint);await began;
    const newest={...hint,paper_id:'newest'},next=writer.save('owned',newest);
    release(response({version:0,data:{}}));await Promise.all([old,next]);
    assert.deepEqual(writes,[newest]);
  }finally{globalThis.fetch=original;}
});

test('tab conflict never retries stale location; a later explicit opening reads the current version',async()=>{
  const original=globalThis.fetch,writes:any[]=[];let gets=0;
  globalThis.fetch=async(url,options)=>{
    if(String(url).endsWith('/session'))return response({csrf_token:'test'});
    if(options?.method==='PUT'){writes.push(JSON.parse(String(options.body)));return writes.length===1?response({detail:{code:'stale_draft',message:'Other tab won'}},409):response({version:5});}
    return response({version:++gets===1?2:4,data:{...hint,paper_id:'other-tab'}});
  };
  try{
    const writer=new LastReviewWriter();await assert.rejects(writer.save('owned',hint),/Other tab won/);
    assert.equal(writes.length,1);
    await writer.save('owned',{...hint,paper_id:'explicit-next'});
    assert.equal(writes[1].version,4);assert.equal(writes[1].data.paper_id,'explicit-next');
  }finally{globalThis.fetch=original;}
});


test('reopening the same exact cell does not write a new hint version',async()=>{
  const original=globalThis.fetch;let puts=0;
  globalThis.fetch=async(url,options)=>{
    if(String(url).endsWith('/session'))return response({csrf_token:'test'});
    if(options?.method==='PUT')puts++;
    return response({version:4,data:hint});
  };
  try{await new LastReviewWriter().save('owned',hint);assert.equal(puts,0);}
  finally{globalThis.fetch=original;}
});

test('a sanitized invalid hint retains CAS version for the next valid opening',async()=>{
  const original=globalThis.fetch;let written:any;
  globalThis.fetch=async(url,options)=>{
    if(String(url).endsWith('/session'))return response({csrf_token:'test'});
    if(options?.method==='PUT'){written=JSON.parse(String(options.body));return response({version:8,data:hint});}
    return response({version:7,data:{}});
  };
  try{await new LastReviewWriter().save('owned',hint);assert.equal(written.version,7);assert.deepEqual(written.data,hint);}
  finally{globalThis.fetch=original;}
});
