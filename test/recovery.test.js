import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { classify, recovery, retryDelay } from "../lib/recovery.js";
import { diagnose } from "../lib/diagnostic.js";
import { readManifest } from "../lib/sample.js";
import consolePage from "../api/console.js";

test("challenge takes precedence over status; block and rate limits stay distinct", () => {
  assert.equal(classify(new Response("", {status:403,headers:{"cf-mitigated":"challenge"}})),"UPSTREAM_CHALLENGE");
  assert.equal(classify(new Response("", {status:403})),"UPSTREAM_BLOCKED");
  assert.equal(classify(new Response("", {status:429})),"UPSTREAM_RATE_LIMITED");
  assert.equal(classify(new Response(""),'<title>Access denied</title>'),"UPSTREAM_BLOCKED");
  assert.equal(retryDelay("60"),60);
  assert.equal(retryDelay("Thu, 01 Jan 1970 00:02:00 GMT",60000),60);
  assert.equal(retryDelay("invalid"),null);
  assert.equal(retryDelay("999999999"),86400);
});

test("diagnostic reports recovery and Ray ID without exposing cookies or body",async()=>{
  let calls=0;
  const result=await diagnose(async()=>{calls++;return new Response("secret html",{status:429,headers:{"retry-after":"300","cf-ray":"abcd-LHR","set-cookie":"secret cookie"}});});
  assert.equal(calls,1);
  assert.equal(result.results.home.recovery.code,"UPSTREAM_RATE_LIMITED");
  assert.equal(result.results.home.recovery.retryAfterSeconds,300);
  assert.equal(result.results.home.rayId,"abcd-LHR");
  assert.ok(!JSON.stringify(result).includes("secret"));
});

test("reader preserves challenge classification instead of reporting HTTP 200 as an error",async()=>{
  await assert.rejects(()=>readManifest("744",async()=>new Response("",{headers:{"cf-mitigated":"challenge"}})),e=>e.code==="UPSTREAM_CHALLENGE"&&!!e.recovery.message);
});

test("console renders human guidance and blocks requests during cooldown",async()=>{
  let html;
  consolePage({method:"GET"},{setHeader(){},status(){return this;},send(value){html=value;}});
  const elements=new Map();let submit;let requests=0;
  const element=()=>({textContent:"",disabled:false,children:[],replaceChildren(){this.children=[];},append(child){this.children.push(child);},addEventListener(_,fn){submit=fn;}});
  const document={getElementById(id){if(!elements.has(id))elements.set(id,element());return elements.get(id);},createElement:element};
  const context={document,setInterval(){},fetch:async()=>{requests++;return {status:502,json:async()=>({recovery:recovery("UPSTREAM_CHALLENGE"),nextCheckAt:new Date(Date.now()+120000).toISOString()})};}};
  vm.runInNewContext(html.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1],context);
  await submit({preventDefault(){}});
  assert.match(elements.get("summary").textContent,/Cloudflare/);
  assert.equal(elements.get("steps").children.length,3);
  assert.equal(elements.get("run").disabled,true);
  await submit({preventDefault(){}});
  assert.equal(requests,1);
});
