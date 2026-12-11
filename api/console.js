import { randomBytes } from "node:crypto";

export default function handler(req,res) {
  res.setHeader("Cache-Control","no-store");
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("Referrer-Policy","no-referrer");
  res.setHeader("X-Frame-Options","DENY");
  if (req.method !== "GET") {
    res.setHeader("Allow","GET");
    return res.status(405).json({error:"METHOD_NOT_ALLOWED"});
  }
  const nonce = randomBytes(18).toString("base64");
  res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  res.setHeader("Content-Type","text/html; charset=utf-8");
  return res.status(200).send(`<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Rx-Tx | Connectivity</title>
<style nonce="${nonce}">*{box-sizing:border-box}body{margin:0;background:#141518;color:#eee;font:16px system-ui,sans-serif;line-height:1.7}main{max-width:540px;margin:8vh auto;padding:24px}h1{font-size:30px;color:#d8bc94}label{display:block;margin:16px 0 6px}input,button{width:100%;font:inherit;padding:13px;border-radius:10px;border:1px solid #555}input{background:#202125;color:#fff;direction:ltr}button{margin-top:14px;background:#d8bc94;color:#181818;font-weight:700}pre{white-space:pre-wrap;overflow-wrap:anywhere;direction:ltr;text-align:left;background:#202125;padding:16px;border-radius:10px;font-size:13px}small{color:#bbb}a{color:#d8bc94}section{margin-top:20px;padding:16px;background:#202125;border-radius:10px}button:disabled{opacity:.5}</style></head>
<body><main><h1>Rx-Tx</h1><p>فحص اتصال Team-X المعتمد من خادم Vercel.</p><small>فحص تجريبي محدود دون رمز. الاختبار لا يعمل قبل موافقة إدارة المصدر.</small><form id="check" autocomplete="off"><button id="run" type="submit">اختبار الاتصال</button></form><section id="summary" role="status" aria-live="polite">جاهز للفحص</section><ol id="steps"></ol><p><a href="https://fareeqx.com/" target="_blank" rel="noopener noreferrer">فتح المصدر مباشرة</a> · <a href="/api/reader">فتح القارئ</a></p><details><summary>التفاصيل الفنية</summary><pre id="result" aria-live="polite">جاهز للفحص</pre></details></main>
<script nonce="${nonce}">
const form=document.getElementById('check'),run=document.getElementById('run'),result=document.getElementById('result'),summary=document.getElementById('summary'),steps=document.getElementById('steps');
let nextCheck=0;
setInterval(()=>{const remaining=Math.max(0,Math.ceil((nextCheck-Date.now())/1000));if(remaining){run.disabled=true;run.textContent='إعادة الفحص بعد '+remaining+' ثانية';}else if(nextCheck){nextCheck=0;run.disabled=false;run.textContent='اختبار الاتصال';}},1000);
form.addEventListener('submit',async e=>{
 e.preventDefault();if(nextCheck>Date.now())return;run.disabled=true;summary.textContent='جاري الفحص…';steps.replaceChildren();
 try{
  const r=await fetch('/api/check',{method:'GET',cache:'no-store',redirect:'error',credentials:'omit'});
  const data=await r.json();result.textContent=JSON.stringify({httpStatus:r.status,...data},null,2);
  const issue=data.recovery||Object.values(data.results||{}).find(row=>row.recovery)?.recovery;
  summary.textContent=issue?issue.message:(data.ok?'نجح اتصال الخادم بجميع المسارات.':'تعذر الفحص. راجع التفاصيل الفنية.');
  for(const text of issue?.steps||[]){const li=document.createElement('li');li.textContent=text;steps.append(li);}
  const timestamp=Date.parse(data.nextCheckAt);if(Number.isFinite(timestamp)&&timestamp>Date.now())nextCheck=timestamp;
 }catch{summary.textContent='تعذر الوصول إلى خدمة الفحص. حاول لاحقًا.';}
 finally{run.disabled=nextCheck>Date.now();}
});
</script></body></html>`);
}
