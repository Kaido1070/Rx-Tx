import {Readable} from "node:stream";
import {pipeline} from "node:stream/promises";
import {guard,manifest,openImage} from "../lib/sample.js";
export default async function handler(req,res){
  if(!guard(req,res))return;
  try{
    if(typeof req.query.page!=="string"||!/^\d{1,2}$/.test(req.query.page))return res.status(400).json({error:"INVALID_PAGE"});
    const data=await manifest(req.query.chapter);
    const r=await openImage(data,Number(req.query.page));
    res.status(200);
    res.setHeader("Content-Type",r.type);
    if(r.length!==undefined)res.setHeader("Content-Length",r.length);
    res.setHeader("Vercel-CDN-Cache-Control","public, s-maxage=120");
    await pipeline(Readable.from(r.chunks),res);
  }catch(e){
    if(res.headersSent||res.destroyed){if(!res.destroyed)res.destroy();return;}
    res.removeHeader("Content-Length");
    res.removeHeader("Vercel-CDN-Cache-Control");
    return res.status(e.status||502).json({error:e.code||"UPSTREAM_ERROR"});
  }
}
