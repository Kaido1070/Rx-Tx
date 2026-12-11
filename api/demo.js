import { guard,manifest,verify } from "../lib/sample.js";
import { recovery } from "../lib/recovery.js";
export default async function handler(req,res){
  if(!guard(req,res)) return;
  try {
    const data=await manifest(req.query.chapter||"744");
    const pages=data.pages.map((p,i)=>({page:i+1,src:"/api/sample-image?chapter="+data.chapter+"&page="+i,width:p.width,height:p.height}));
    const results=req.query.verify==="1"?await verify(data):undefined;
    const ok=results?results.length===pages.length&&results.every(p=>p.ok):true;
    res.setHeader("Vercel-CDN-Cache-Control","public, s-maxage=120");
    return res.status(ok?200:502).json({ok,title:"Demonic Emperor",chapter:data.chapter,sourceUrl:data.url,pageCount:pages.length,pages,...(results?{verified:results}: {})});
  }catch(e){return res.status(e.status||502).json({error:e.code||"UPSTREAM_ERROR",recovery:e.recovery||recovery(e.code||"UPSTREAM_ERROR")});}
}
