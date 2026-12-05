import { timingSafeEqual } from "node:crypto";

const targets = Object.freeze([
  ["home","https://fareeqx.com/"],
  ["archive","https://fareeqx.com/series"],
  ["series","https://fareeqx.com/series/demonic-emperor"],
  ["chapter","https://fareeqx.com/series/demonic-emperor/744"]
]);

export function authorized(header, secret) {
  if (typeof secret !== "string" || secret.length < 32 || typeof header !== "string") return false;
  const expected = Buffer.from("Bearer " + secret);
  const supplied = Buffer.from(header);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

async function readPrefix(response, max = 65536) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let output = "";
  try {
    while (bytes < max) {
      const {value,done} = await reader.read();
      if (done) break;
      const part = value.subarray(0,max-bytes);
      output += decoder.decode(part,{stream:true});
      bytes += part.byteLength;
    }
    return output + decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function diagnose(fetcher = fetch) {
  const results = {};
  let failed = false;
  for (const [name,url] of targets) {
    if (failed) {
      results[name] = {ok:false,skipped:true};
      continue;
    }
    const started = Date.now();
    try {
      const response = await fetcher(url,{
        method:"GET", redirect:"manual",
        headers:{Accept:"text/html,application/xhtml+xml","User-Agent":"Rx-Tx authorized integration diagnostic/0.1"},
        signal:AbortSignal.timeout(5000)
      });
      const type = response.headers.get("content-type") || "";
      const html = /text\/html|application\/xhtml\+xml/i.test(type) ? await readPrefix(response) : "";
      if (!html) await response.body?.cancel().catch(() => {});
      const challenge = response.headers.get("cf-mitigated") === "challenge" ||
        /<title[^>]*>\s*(?:just a moment|attention required|access denied)/i.test(html) ||
        /id=["']challenge-form["']/i.test(html);
      const ok = response.ok && !challenge && /text\/html|application\/xhtml\+xml/i.test(type);
      results[name] = {ok,status:response.status,ms:Date.now()-started,contentType:type,challenge};
      failed = !ok;
    } catch (error) {
      results[name] = {ok:false,error:error?.name === "TimeoutError" ? "TIMEOUT" : "UPSTREAM_ERROR",ms:Date.now()-started};
      failed = true;
    }
  }
  return {ok:!failed,source:"teamx",checkedAt:new Date().toISOString(),results};
}
