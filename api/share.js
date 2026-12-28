function htmlEscape(value) {
  return String(value).replace(/[&<>"']/g, (character) => {
    const entities = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}

function getText(value, maxLength) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

function getPublicOrigin(req) {
  const host = String(req.headers.host || process.env.VERCEL_URL || "")
    .trim()
    .toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/.test(host)) {
    return null;
  }

  const isLocalHost = /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(host);
  return `${isLocalHost ? "http" : "https"}://${host}`;
}

function getImageUrl(value, origin) {
  if (!value) return "";
  try {
    const imageUrl = new URL(value, origin);
    if (
      imageUrl.protocol !== "https:" &&
      !(imageUrl.protocol === "http:" && origin.startsWith("http://localhost"))
    ) {
      return "";
    }
    return imageUrl.href;
  } catch {
    return "";
  }
}

function getImageType(image) {
  const pathname = new URL(image).pathname.toLowerCase();
  if (pathname.endsWith(".png")) return "image/png";
  if (pathname.endsWith(".webp")) return "image/webp";
  if (pathname.endsWith(".gif")) return "image/gif";
  if (pathname.endsWith(".avif")) return "image/avif";
  return "image/jpeg";
}

module.exports = function handler(req, res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=86400");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).send("Method Not Allowed");
  }

  const query = req.query || {};
  const place = getText(query.place, 1000);
  if (!place) return res.status(400).send("رابط المشاركة غير مكتمل.");

  const origin = getPublicOrigin(req);
  if (!origin) return res.status(400).send("تعذر تحديد عنوان الموقع.");

  const title = getText(query.title, 180) || "اكتشف الأردن";
  const description =
    getText(query.description, 500) ||
    `${title} — اكتشف هذا المكان في الأردن مع بوابة من هون أنا.`;
  const image = getImageUrl(getText(query.image, 2000), origin);

  const destination = new URL("/", origin);
  destination.searchParams.set("place", place);

  const previewUrl = new URL("/api/share", origin);
  previewUrl.searchParams.set("place", place);
  previewUrl.searchParams.set("title", title);
  previewUrl.searchParams.set("description", description);
  if (image) previewUrl.searchParams.set("image", image);

  const escapedTitle = htmlEscape(title);
  const escapedDescription = htmlEscape(description);
  const escapedImage = htmlEscape(image);
  const escapedPreviewUrl = htmlEscape(previewUrl.href);
  const escapedDestination = htmlEscape(destination.href);
  const redirectTarget = JSON.stringify(destination.href).replace(/</g, "\\u003c");
  const imageType = image ? getImageType(image) : "";

  res.setHeader("Content-Type", "text/html; charset=utf-8");
  return res.status(200).send(`<!doctype html>
<html lang="ar" dir="rtl">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapedTitle} | من هون أنا</title>
    <meta name="description" content="${escapedDescription}">
    <meta name="robots" content="index,follow">
    <link rel="canonical" href="${escapedPreviewUrl}">
    <meta property="og:type" content="website">
    <meta property="og:locale" content="ar_JO">
    <meta property="og:site_name" content="من هون أنا">
    <meta property="og:title" content="${escapedTitle}">
    <meta property="og:description" content="${escapedDescription}">
    <meta property="og:url" content="${escapedPreviewUrl}">
    ${image ? `<meta property="og:image" content="${escapedImage}"><meta property="og:image:secure_url" content="${escapedImage}"><meta property="og:image:type" content="${imageType}"><meta property="og:image:alt" content="${escapedTitle}">` : ""}
    <meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}">
    <meta name="twitter:title" content="${escapedTitle}">
    <meta name="twitter:description" content="${escapedDescription}">
    ${image ? `<meta name="twitter:image" content="${escapedImage}"><meta name="twitter:image:alt" content="${escapedTitle}">` : ""}
    <script>window.location.replace(${redirectTarget});</script>
    <meta http-equiv="refresh" content="0;url=${escapedDestination}">
  </head>
  <body>
    <p>جارٍ فتح البطاقة… <a href="${escapedDestination}">اضغط هنا لفتح المكان</a></p>
  </body>
</html>`);
};
