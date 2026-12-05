import { parseTeamXCanvasPageMeta } from "./teamx-pages.js";

const base = "https://fareeqx.com/series/demonic-emperor";
export const samples = ["744", "743"];
const allowed = new Set(["fareeqx.com","www.fareeqx.com","cdn.fareeqx.com"]);
const MAX_IMAGE = 4_200_000;
const MAX_HTML = 2_500_000;
const MAX_PAGES = 12;
const cache = new Map();
const inflight = new Map();

export function validSample(chapter) { return typeof chapter === "string" && samples.includes(chapter); }
export function safeImage(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.port && !url.username && !url.password && allowed.has(url.hostname) && !url.hash;
  } catch { return false; }
}
export function failure(code, status=502) { return Object.assign(new Error(code),{code,status}); }
async function bytes(response,limit) {
  const reader = response.body?.getReader();
  if (!reader) throw failure("EMPTY_BODY");
  const parts = []; let total = 0;
  try {
    while (true) {
      const {value,done} = await reader.read();
      if(done) break;
      total += value.byteLength;
      if(total>limit) throw failure("BODY_TOO_LARGE");
      parts.push(Buffer.from(value));
    }
    return Buffer.concat(parts,total);
  } finally { await reader.cancel().catch(()=>{}); }
}
async function get(url,accept,referer,fetcher) {
  const response = await fetcher(url,{redirect:"manual",signal:AbortSignal.timeout(7000),headers:{Accept:accept,"User-Agent":"Rx-Tx authorized integration trial/0.2",...(referer?{Referer:referer}:{})}});
  if(!response.ok || response.headers.get("cf-mitigated")==="challenge") {
    await response.body?.cancel().catch(()=>{});
    throw failure("UPSTREAM_HTTP_"+response.status);
  }
  return response;
}
export async function readManifest(chapter,fetcher=fetch) {
  if(!validSample(chapter)) throw failure("SAMPLE_NOT_ALLOWED",400);
  const url=base+"/"+chapter;
  const response=await get(url,"text/html,application/xhtml+xml",undefined,fetcher);
  const html=(await bytes(response,MAX_HTML)).toString("utf8");
  if(/<title[^>]*>\s*(?:just a moment|attention required|access denied)/i.test(html)||/id=["']challenge-form["']/i.test(html)) throw failure("UPSTREAM_CHALLENGE");
  const raw = parseTeamXCanvasPageMeta(html);
  if(!raw.length) throw failure("NO_READER_PAGES");
  if(raw.length>MAX_PAGES) throw failure("SAMPLE_PAGE_LIMIT");
  if(raw.some(p=>!safeImage(p.url))) throw failure("UNAPPROVED_IMAGE_HOST");
  return {chapter,url,pages:raw};
}
export async function manifest(chapter) {
  if(!validSample(chapter)) throw failure("SAMPLE_NOT_ALLOWED",400);
  const hit=cache.get(chapter);
  if(hit && Date.now()<hit.until) return hit.data;
  if(!inflight.has(chapter)) inflight.set(chapter,readManifest(chapter).then(data=>{cache.set(chapter,{data,until:Date.now()+120000});return data;}).finally(()=>inflight.delete(chapter)));
  return inflight.get(chapter);
}
export function rasterType(body) {
  if(body.length<12) return null;
  if(body[0]===255&&body[1]===216&&body[2]===255) return "image/jpeg";
  if(body.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return "image/png";
  if(body.toString("ascii",0,4)==="RIFF"&&body.toString("ascii",8,12)==="WEBP") return "image/webp";
  if(body.toString("ascii",0,6)==="GIF87a"||body.toString("ascii",0,6)==="GIF89a") return "image/gif";
  if(body.toString("ascii",4,8)==="ftyp"&&/^(avif|avis)$/.test(body.toString("ascii",8,12))) return "image/avif";
  return null;
}
export async function image(data,index,fetcher=fetch) {
  const page=data.pages[index];
  if(!Number.isInteger(index)||index<0||!page||!safeImage(page.url)) throw failure("INVALID_PAGE",400);
  const r=await get(page.url,"image/jpeg,image/png,image/webp",data.url,fetcher);
  const buffer=await bytes(r,MAX_IMAGE);
  const type=rasterType(buffer);
  if(!type) throw failure("INVALID_IMAGE_BYTES");
  return {buffer,type};
}
export async function verify(data) {
  const results=[];
  // Bounded verification, stop on a failed upstream request.
  for(let start=0;start<data.pages.length;start+=3){
    const batch=await Promise.all(data.pages.slice(start,start+3).map(async (_,i)=>{
      const index=start+i;
      try { const r=await image(data,index); return {page:index+1,ok:true,bytes:r.buffer.length,type:r.type}; }
      catch(e){return {page:index+1,ok:false,error:e.code||"UPSTREAM_ERROR"};}
    }));
    results.push(...batch);
    if(batch.some(x=>!x.ok)) break;
  }
  return results;
}
export function guard(req,res) {
  res.setHeader("Cache-Control","no-store");
  res.setHeader("X-Content-Type-Options","nosniff");
  if(req.method!=="GET"){res.setHeader("Allow","GET");res.status(405).json({error:"METHOD_NOT_ALLOWED"});return false;}
  if(process.env.TEAMX_ACCESS_APPROVED!=="true"){res.status(503).json({error:"SOURCE_APPROVAL_REQUIRED"});return false;}
  return true;
}
