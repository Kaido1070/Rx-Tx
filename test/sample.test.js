import test from "node:test";
import assert from "node:assert/strict";
import {readManifest,safeImage,image,verify,openImage} from "../lib/sample.js";
test("fixed chapter only and exact allowed image hosts",async()=>{
  assert.equal(safeImage("https://cdn.fareeqx.com/a.jpg"),true);
  assert.equal(safeImage("https://cdn.fareeqx.com.evil.example/a.jpg"),false);
  await assert.rejects(()=>readManifest("999",()=>assert.fail("no fetch")),e=>e.code==="SAMPLE_NOT_ALLOWED");
  const data=await readManifest("744",async()=>new Response('<div class="image_list"><canvas data-src="https://cdn.fareeqx.com/page.jpg"></canvas></div>'));
  assert.equal(data.pages.length,1);
  const buf=Buffer.from([255,216,255,0,1,2,3,4,5,6,7,8]);
  const output=await image(data,0,async()=>new Response(buf));
  assert.deepEqual(output.buffer,buf);
  await assert.rejects(()=>image(data,0,async()=>new Response("<html>not an image</html>")),e=>e.code==="INVALID_IMAGE_BYTES");
});
test("reject unknown image hosts, blocks, and empty readers",async()=>{
  await assert.rejects(()=>readManifest("744",async()=>new Response('<div class="image_list"><img src="https://evil.example/x.jpg"></div>')),e=>e.code==="UNAPPROVED_IMAGE_HOST");
  await assert.rejects(()=>readManifest("744",async()=>new Response("blocked",{status:403})),e=>e.code==="UPSTREAM_HTTP_403");
  await assert.rejects(()=>readManifest("744",async()=>new Response("<html>empty</html>")),e=>e.code==="NO_READER_PAGES");
});

test("944 and 945 accept a bounded manifest above the old 12-page limit",async()=>{
  const html='<div class="image_list">'+Array.from({length:24},(_,i)=>'<canvas data-src="https://cdn.fareeqx.com/'+i+'.jpg"></canvas>').join('')+'</div>';
  for(const chapter of ["944","945"]){
    const data=await readManifest(chapter,async url=>{assert.equal(url,"https://fareeqx.com/series/demonic-emperor/"+chapter);return new Response(html);});
    assert.equal(data.pages.length,24);
    const buf=Buffer.from([255,216,255,0,1,2,3,4,5,6,7,8]);
    const batch=await verify(data,9,async()=>new Response(buf));
    assert.deepEqual(batch.map(p=>p.page),[10,11,12,13,14,15,16,17,18]);
    assert.ok(batch.every(p=>p.ok&&p.bytes===buf.length));
    await assert.rejects(()=>verify(data,24),e=>e.code==="INVALID_VERIFY_OFFSET");
  }
});
test("reject manifests above the new bounded cap",async()=>{
  const html='<div class="image_list">'+Array.from({length:101},(_,i)=>'<canvas data-src="https://cdn.fareeqx.com/'+i+'.jpg"></canvas>').join('')+'</div>';
  await assert.rejects(()=>readManifest("944",async()=>new Response(html)),e=>e.code==="SAMPLE_PAGE_LIMIT");
});

test("streams image larger than old Vercel buffer cap byte-for-byte",async()=>{
  const data={url:"https://fareeqx.com/series/demonic-emperor/945",pages:[{url:"https://cdn.fareeqx.com/large.jpg"}]};
  const buf=Buffer.alloc(5_100_000,123);buf.set([255,216,255]);
  const fetcher=async()=>new Response(new ReadableStream({start(c){c.enqueue(buf.subarray(0,4));c.enqueue(buf.subarray(4,100_000));c.enqueue(buf.subarray(100_000));c.close();}}),{headers:{"content-length":String(buf.length)}});
  const r=await openImage(data,0,fetcher);assert.equal(r.type,"image/jpeg");assert.equal(r.length,buf.length);
  const parts=[];for await(const part of r.chunks)parts.push(part);assert.deepEqual(Buffer.concat(parts),buf);
  assert.deepEqual(await verify(data,0,fetcher),[{page:1,ok:true,bytes:buf.length,type:"image/jpeg"}]);
  await assert.rejects(()=>openImage(data,0,async()=>new Response(buf,{headers:{"content-length":"24000001"}})),e=>e.code==="BODY_TOO_LARGE");
});
