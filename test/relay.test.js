import test from "node:test";
import assert from "node:assert/strict";
import { createRelay, pageTarget } from "../lib/rany-relay.js";

const secret="x".repeat(40), env={RX_TX_SHARED_SECRET:secret,TEAMX_ACCESS_APPROVED:"true"};
const chapter="https://fareeqx.com/series/demonic-emperor/744";
const response=()=>({headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.code=n;return this;},json(v){this.body=v;return this;},send(v){this.body=v;return this;},end(){return this;}});
const req=(url=chapter)=>({method:"GET",headers:{authorization:"Bearer "+secret},query:{kind:"html",url}});
const html=()=>new Response('<html><div class="image_list"><canvas data-src="https://cdn.fareeqx.com/page.jpg"></canvas></div></html>',{headers:{"content-type":"text/html; charset=utf-8"}});

test("Rany contract accepts approved page routes, refuses arbitrary URLs and images",()=>{
  for (const url of [chapter,"https://fareeqx.com/","https://fareeqx.com/series?page=2","https://fareeqx.com/ajax/search?keyword=solo","https://fareeqx.com/index.php/series/demo/1.5"]) assert.ok(pageTarget(url),url);
  for (const url of ["https://evil.test/series/demo","http://fareeqx.com/","https://fareeqx.com/admin","https://cdn.fareeqx.com/p.jpg","https://fareeqx.com/series/a%2fb","https://fareeqx.com/series?token=private","https://u:p@fareeqx.com/","https://fareeqx.com/series?page=1&page=2"]) assert.equal(pageTarget(url),null,url);
});

test("auth and source approval gates precede upstream access",async()=>{
  let calls=0;const fetcher=async()=>{calls++;return html();};
  const handler=createRelay(fetcher,env), bad=req();bad.headers.authorization="Bearer wrong";
  let res=response();await handler(bad,res);assert.equal(res.code,401);
  res=response();await createRelay(fetcher,{...env,TEAMX_ACCESS_APPROVED:"false"})(req(),res);assert.equal(res.code,503);
  const image=req("https://cdn.fareeqx.com/p.jpg");res=response();await handler(image,res);assert.equal(res.code,400);
  assert.equal(calls,0);
});

test("HTML passes unchanged, requests coalesce and expire; credentials are never forwarded",async()=>{
  let calls=0, time=0;
  const handler=createRelay(async(url,init)=>{
    calls++;assert.equal(url,chapter);assert.equal(init.redirect,"manual");
    assert.equal(init.headers.Cookie,undefined);assert.equal(init.headers.Authorization,undefined);return html();
  },env,()=>time);
  const a=response(),b=response();await Promise.all([handler(req(),a),handler(req(),b)]);
  assert.equal(calls,1);assert.equal(a.code,200);assert.equal(a.body.toString(),await html().text());
  const hit=response();await handler(req(),hit);assert.equal(hit.headers["X-Rx-Tx-Cache"],"HIT");
  time=120001;await handler(req(),response());assert.equal(calls,2);
});

test("challenges never become HTML successes or enter cache",async()=>{
  let calls=0;const handler=createRelay(async()=>{calls++;return new Response('<title>Just a moment...</title>',{headers:{"content-type":"text/html"}});},env);
  for(let i=0;i<2;i++){const res=response();await handler(req(),res);assert.equal(res.code,403);assert.equal(res.body.error,"UPSTREAM_CHALLENGE");}
  assert.equal(calls,2);
});

test("redirects cannot leak the secret outside reviewed source routes",async()=>{
  for(const [location,status] of [["https://evil.test/",502],["/series/demonic-emperor/744.0",301]]){
    const res=response();await createRelay(async()=>new Response(null,{status:301,headers:{location}}),env)(req(),res);
    assert.equal(res.code,status);
    if(status===301)assert.equal(res.headers.Location,"https://fareeqx.com/series/demonic-emperor/744.0");
  }
});

test("non-HTML and oversized pages fail without relay content",async()=>{
  for(const [r,code] of [[new Response('{}',{headers:{"content-type":"application/json"}}),"INVALID_HTML_TYPE"],[new Response('a'.repeat(3000001),{headers:{"content-type":"text/html"}}),"BODY_TOO_LARGE"]]){
    const res=response();await createRelay(async()=>r,env)(req(),res);assert.equal(res.code,502);assert.equal(res.body.error,code);
  }
});
