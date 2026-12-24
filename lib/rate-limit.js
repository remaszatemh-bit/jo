/* ==========================================================
   Rate Limit موزّع على Vercel Serverless — عبر Upstash Redis
   (REST API — بدون مكتبات خارجية)

   • عدّادات مشتركة بين كل الـ instances (Redis واحد)
   • فشل Redis → رفض الطلب (fail-closed) حتى لا تُتجاوز الحماية بصمت
   • متغيرات البيئة المطلوبة في Vercel:
       UPSTASH_REDIS_REST_URL
       UPSTASH_REDIS_REST_TOKEN
   ========================================================== */

const RL_WINDOW_SEC = 60; // نافذة الدقيقة
const RL_MAX_PER_MIN = 20;
const RL_MAX_PER_HOUR = 100;

function upstashHeaders() {
  return {
    Authorization: `Bearer ${process.env.UPSTASH_REDIS_REST_TOKEN}`,
  };
}

async function upstash(command) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  if (!url || !process.env.UPSTASH_REDIS_REST_TOKEN) return null; // غير مهيأ
  const res = await fetch(`${url}/`, {
    method: "POST",
    headers: { ...upstashHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error(`Upstash HTTP ${res.status}`);
  const data = await res.json();
  return data?.result;
}

/**
 * يُرجع { allowed, failClosed } — failClosed=true يعني أن القرار إجباري بسبب فشل Redis.
 */
export async function rateLimit(ip, { maxPerMin = RL_MAX_PER_MIN, maxPerHour = RL_MAX_PER_HOUR } = {}) {
  try {
    const now = Math.floor(Date.now() / 1000);
    const minuteBucket = Math.floor(now / RL_WINDOW_SEC);
    const hourBucket = Math.floor(now / 3600);
    const minuteKey = `rl:m:${minuteBucket}:${ip}`;
    const hourKey = `rl:h:${hourBucket}:${ip}`;

    // INCR على المفتاحين + EXPIRE للمفاتيح الجديدة (pipeline عبر مصفوفة أوامر)
    const minuteCount = await upstash(["INCR", minuteKey]);
    if (minuteCount === 1) {
      await upstash(["EXPIRE", minuteKey, String(RL_WINDOW_SEC * 2)]);
    }
    const hourCount = await upstash(["INCR", hourKey]);
    if (hourCount === 1) {
      await upstash(["EXPIRE", hourKey, "7200"]);
    }

    if (minuteCount > maxPerMin || hourCount > maxPerHour) {
      return { allowed: false, failClosed: false };
    }
    return { allowed: true, failClosed: false };
  } catch (error) {
    // فشل Redis → ارفض الطلب (fail-closed) حتى لا تُتجاوز الحماية بصمت
    console.error("Rate limit Redis failure:", error?.message || error);
    return { allowed: false, failClosed: true };
  }
}

/**
 * استخراج IP العميل من ترويسات Vercel القياسية.
 */
export function clientIp(req) {
  return (
    (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
    req.headers["x-real-ip"] ||
    req.socket?.remoteAddress ||
    "unknown"
  );
}
