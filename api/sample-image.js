import { guard,manifest,image } from "../lib/sample.js";
export default async function handler(req,res){
  if(!guard(req,res)) return;
  try{
    if(typeof req.query.page!=="string"||!/^\d{1,2}$/.test(req.query.page))return res.status(400).json({error:"INVALID_PAGE"});
    const data=await manifest(req.query.chapter);
    const r=await image(data,Number(req.query.page));
    res.setHeader("Content-Type",r.type);
    res.setHeader("Content-Length",r.buffer.length);
    res.setHeader("Vercel-CDN-Cache-Control","public, s-maxage=120");
    return res.status(200).send(r.buffer);
  }catch(e){return res.status(e.status||502).json({error:e.code||"UPSTREAM_ERROR"});}
}
