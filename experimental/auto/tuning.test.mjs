import test from "node:test";
import assert from "node:assert/strict";
import {PROFILES,SLOT_MS,probe,parseProbe,createScores,record,rank,feedback,parseFeedback,endMarker,parseEnd} from "./tuning.mjs";
test("round-trip every optical profile and reject corrupt headers",()=>{
  for(let i=0;i<PROFILES.length;i++){
    const b=probe(123456,i,2000,88);
    assert.equal(b.length,PROFILES[i].bytes);
    assert.deepEqual(parseProbe(b),{session:123456,index:i,elapsed:2000,seq:88});
    b[0]=0;assert.equal(parseProbe(b),null);
  }
  assert.equal(parseProbe(new Uint8Array(3)),null);
});
test("rank counts unique frames, excludes warmup and incomplete windows",()=>{
  const s=createScores();
  for(let i=0;i<10;i++) record(s,{index:0,elapsed:1100+i*500,seq:i});
  record(s,{index:0,elapsed:3000,seq:2});
  record(s,{index:1,elapsed:500,seq:1});
  record(s,{index:1,elapsed:SLOT_MS,seq:2});
  record(s,{index:2,elapsed:3300,seq:1});
  const r=rank(s);
  assert.equal(r[0].index,0);assert.equal(r[0].frames,10);
  assert.equal(r[0].eligible,true);assert.equal(r.find(x=>x.index===1).frames,0);
  assert.equal(r.find(x=>x.index===2).eligible,false);
});
test("feedback must match the session and a valid profile",()=>{
  assert.equal(parseFeedback(feedback(4294967295,0),4294967295),0);
  assert.equal(parseFeedback(feedback(123,3),124),null);
  assert.equal(parseFeedback("ZTFEED1:123:99",123),null);
  assert.equal(parseEnd(endMarker(123)),123);
  assert.equal(parseEnd("ZTEND1:9999999999"),null);
});

