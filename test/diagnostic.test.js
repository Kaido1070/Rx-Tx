import test from "node:test";
import assert from "node:assert/strict";
import {authorized,diagnose} from "../lib/diagnostic.js";
test("authentication fails closed",()=>{
  const key="x".repeat(32);
  assert.equal(authorized("Bearer "+key,key),true);
  assert.equal(authorized("Bearer "+key+"x",key),false);
  assert.equal(authorized("Bearer x","x"),false);
  assert.equal(authorized(undefined,key),false);
});
test("only fixed approved routes, manual redirects, no raw content",async()=>{
  const seen=[];
  const result=await diagnose(async (url,options)=>{
    seen.push(url);
    assert.equal(options.redirect,"manual");
    return new Response("<html>private diagnostic fixture</html>",{headers:{"content-type":"text/html"}});
  });
  assert.equal(result.ok,true);
  assert.equal(seen.length,4);
  assert.ok(seen.every(url=>new URL(url).hostname==="fareeqx.com"));
  assert.ok(!JSON.stringify(result).includes("private diagnostic fixture"));
});
for(const status of [403,429,503,302]) {
  test("stops after HTTP "+status,async()=>{
    let count=0;
    const result=await diagnose(async()=>{
      count++;
      return new Response("",{status,headers:{"content-type":"text/html"}});
    });
    assert.equal(count,1);
    assert.equal(result.ok,false);
    assert.equal(result.results.home.status,status);
    assert.equal(result.results.chapter.skipped,true);
  });
}
test("stops on a challenge response",async()=>{
  let count=0;
  const result=await diagnose(async()=>{
    count++;
    return new Response("<title>Just a moment...</title>",{headers:{"content-type":"text/html"}});
  });
  assert.equal(count,1);
  assert.equal(result.results.home.challenge,true);
});
