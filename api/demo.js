import { guard,manifest,verify } from "../lib/sample.js";
export default async function handler(req,res){
  if(!guard(req,res)) return;
  try {
    const data=await manifest(req.query.chapter||"744");
    const pages=data.pages.map((p,i)=>({page:i+1,src:"/api/sample-image?chapter="+data.chapter+"&page="+i,width:p.width,height:p.height}));
    const wantsVerify=req.query.verify==="1";
    const from=req.query.verifyFrom===undefined?0:typeof req.query.verifyFrom==="string"&&/^\d{1,2}$/.test(req.query.verifyFrom)?Number(req.query.verifyFrom):NaN;
    const results=wantsVerify?await verify(data,from):undefined;
    const ok=results?results.length>0&&results.every(p=>p.ok):true;
    const next=results&&ok&&from+results.length<pages.length?from+results.length:null;
    res.setHeader("Vercel-CDN-Cache-Control","public, s-maxage=120");
    return res.status(ok?200:502).json({ok,title:"Demonic Emperor",chapter:data.chapter,sourceUrl:data.url,pageCount:pages.length,pages,...(results?{verified:results,verificationComplete:ok&&from===0&&next===null,nextVerifyFrom:next}: {})});
  }catch(e){return res.status(e.status||502).json({error:e.code||"UPSTREAM_ERROR"});}
}
