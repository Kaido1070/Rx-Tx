export default function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({error:"METHOD_NOT_ALLOWED"});
  }
  return res.status(200).json({ok:true,service:"Rx-Tx",version:"0.2.0",phase:"rany-relay",contract:"rany-html-v1",relayConfigured:typeof process.env.RX_TX_SHARED_SECRET === "string" && process.env.RX_TX_SHARED_SECRET.length >= 32});
}
