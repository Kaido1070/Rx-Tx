import test from "node:test";
import assert from "node:assert/strict";
import handler from "../api/check.js";
function response() {
  return {headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.code=n;return this;},json(body){this.body=body;return this;}};
}
test("trial requires upstream approval, not a bearer key; shares repeated results",async(t)=>{
  const original=globalThis.fetch, approved=process.env.TEAMX_ACCESS_APPROVED;
  t.after(()=>{globalThis.fetch=original;if(approved===undefined)delete process.env.TEAMX_ACCESS_APPROVED;else process.env.TEAMX_ACCESS_APPROVED=approved;});
  let calls=0;
  globalThis.fetch=async()=>{calls++;return new Response("<html>ok</html>",{headers:{"content-type":"text/html"}});};
  delete process.env.TEAMX_ACCESS_APPROVED;
  let res=response();
  await handler({method:"GET",headers:{}},res);
  assert.equal(res.code,503);
  assert.equal(calls,0);
  process.env.TEAMX_ACCESS_APPROVED="true";
  res=response();
  await handler({method:"GET",headers:{}},res);
  assert.equal(res.code,200);
  assert.equal(calls,4);
  await handler({method:"GET",headers:{}},response());
  assert.equal(calls,4);
});
