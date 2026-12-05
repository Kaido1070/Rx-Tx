import test from "node:test";
import assert from "node:assert/strict";
import { createRelay, pageTarget, imageTarget } from "../api/relay.js";
const secret = "x".repeat(32);
const env = { TEAMX_ACCESS_APPROVED: "true", RX_TX_SHARED_SECRET: secret };
const target = "https://fareeqx.com/series/demonic-emperor/744";
function response() {
  return { headers: {}, setHeader(k,v){this.headers[k]=v;},status(n){this.code=n;return this;},
    json(v){this.body=v;return this;},send(v){this.body=v;return this;},end(){return this;} };
}
const req = (query, auth = "Bearer "+secret) => ({method:"GET",headers:{authorization:auth},query});
test("only exact source routes and hosts are allowed",()=>{
  for (const url of [target,"https://fareeqx.com/","https://fareeqx.com/series?page=2","https://fareeqx.com/ajax/search?keyword=abc","https://fareeqx.com/series/demo/114.3","https://fareeqx.com/series/%D9%85%D8%A7%D9%86%D8%AC%D8%A7/1"]) assert.ok(pageTarget(url),url);
  for (const url of ["https://evil.test/series/demo","https://fareeqx.com/admin","https://fareeqx.com/series/demo?token=x","https://fareeqx.com/series/a%2Fb","http://fareeqx.com/series/demo","https://fareeqx.com:123/series/demo"]) assert.equal(pageTarget(url),null,url);
  assert.ok(imageTarget("https://cdn.fareeqx.com/images/page.jpg"));
  assert.equal(imageTarget("https://fareeqx.com.evil.test/image.jpg"),null);
});
test("approval and authentication are required before upstream access",async()=>{
  let calls=0; const fetcher=async()=>{calls++;throw Error("unexpected");};
  let res=response(); await createRelay(fetcher,env)(req({kind:"html",url:target},"bad"),res);
  assert.equal(res.code,401);
  res=response();await createRelay(fetcher,{...env,TEAMX_ACCESS_APPROVED:"false"})(req({kind:"html",url:target}),res);
  assert.equal(res.code,503);assert.equal(calls,0);
});
test("original raster bytes and HTML pass unchanged, challenge stops",async()=>{
  const html="<html>chapter</html>";let res=response();
  await createRelay(async()=>new Response(html,{headers:{"content-type":"text/html"}}),env)(req({kind:"html",url:target}),res);
  assert.equal(res.code,200);assert.equal(res.body.toString(),html);
  const jpg=Buffer.from([255,216,255,1,2,3,4,5,6,7,8,9]);
  res=response();await createRelay(async()=>new Response(jpg),env)(req({kind:"image",url:"https://cdn.fareeqx.com/p.jpg",referer:target}),res);
  assert.equal(res.code,200);assert.deepEqual(res.body,jpg);
  res=response();await createRelay(async()=>new Response("<title>Just a moment</title>",{headers:{"content-type":"text/html"}}),env)(req({kind:"html",url:target}),res);
  assert.equal(res.code,403);
});
test("redirect cannot escape allowlist",async()=>{
  const res=response();
  await createRelay(async()=>new Response(null,{status:302,headers:{location:"https://example.com/"} }),env)(req({kind:"html",url:target}),res);
  assert.equal(res.code,502);
});
test("gif and avif bytes are recognised as images",async()=>{
  const { rasterType } = await import("../lib/sample.js");
  assert.equal(rasterType(Buffer.from("GIF89a\0\0\0\0\0\0","ascii")),"image/gif");
  assert.equal(rasterType(Buffer.concat([Buffer.from([0,0,0,28]),Buffer.from("ftypavif\0\0\0\0","ascii")])),"image/avif");
});
