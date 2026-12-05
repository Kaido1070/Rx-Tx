export default function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({error:"METHOD_NOT_ALLOWED"});
  }
  return res.status(200).json({ok:true,service:"Rx-Tx",version:"0.1.0",phase:"connectivity"});
}
