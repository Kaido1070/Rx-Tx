import { authorized, diagnose } from "../lib/diagnostic.js";

export default async function handler(req,res) {
  res.setHeader("Cache-Control","no-store");
  res.setHeader("X-Content-Type-Options","nosniff");
  if (req.method !== "GET") {
    res.setHeader("Allow","GET");
    return res.status(405).json({error:"METHOD_NOT_ALLOWED"});
  }
  if (!authorized(req.headers.authorization,process.env.RX_TX_KEY)) {
    return res.status(401).json({error:"UNAUTHORIZED"});
  }
  if (process.env.TEAMX_ACCESS_APPROVED !== "true") {
    return res.status(503).json({error:"SOURCE_APPROVAL_REQUIRED"});
  }
  const result = await diagnose();
  return res.status(result.ok ? 200 : 502).json(result);
}
