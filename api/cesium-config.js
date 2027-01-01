module.exports = function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const token = (process.env.CESIUM_ION_TOKEN || "").trim();
  res.setHeader("Cache-Control", "private, max-age=300");
  return res.status(200).json({ token });
};
