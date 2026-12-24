/* ==========================================================
   Rate Limit موزّع على Vercel Serverless — عبر Upstash Redis
   (REST API — بدون مكتبات خارجية)

   • عدّادات مشتركة بين كل الـ instances (Redis واحد)
   • فشل Redis أو غياب المتغيرات → رفض الطلب (Fail-Closed)
   • ذرّية: SET NX + INCR داخل pipeline واحد
   • مصدر IP: x-forwarded-for (يضيفه Vercel ولا يمكن للعميل تزويره)

   متغيرات البيئة المطلوبة في Vercel:
       UPSTASH_REDIS_REST_URL
       UPSTASH_REDIS_REST_TOKEN
   ========================================================== */

const RL_WINDOW_SEC = 60;
const RL_MAX_PER_MIN = 20;
const RL_MAX_PER_HOUR = 100;

function upstashConfigured() {
  return Boolean(
    process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN,
  );
}

async function upstashPipeline(commands) {
  const res = await fetch(`${process.env.UPSTASH_REDIS_REST_URL}/pipeline`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.UPSTASH_REDIS_REST_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(commands),
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error(`Upstash HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data) || data.length < commands.length) {
    throw new Error("Upstash pipeline returned unexpected shape");
  }
  return data.map((r) => r?.result);
}

/**
 * يُرجع { allowed, failClosed, reason }.
 * - غير مهيأ أو فشل/مهلة → allowed:false مع failClosed:true (رفض آمن دائماً)
 * - ذرّية: SET NX (يضبط EXPIRE مرة واحدة فقط بأمان) + INCR داخل pipeline واحد
 */
export async function rateLimit(
  ip,
  { maxPerMin = RL_MAX_PER_MIN, maxPerHour = RL_MAX_PER_HOUR } = {},
) {
  if (!upstashConfigured()) {
    console.error(
      "Rate limit غير مهيأ: متغيرات Upstash مفقودة — رفض الطلب (Fail-Closed).",
    );
    return { allowed: false, failClosed: true, reason: "not_configured" };
  }

  try {
    const now = Math.floor(Date.now() / 1000);
    const minuteBucket = Math.floor(now / RL_WINDOW_SEC);
    const hourBucket = Math.floor(now / 3600);
    const minuteKey = `rl:m:${minuteBucket}:${ip}`;
    const hourKey = `rl:h:${hourBucket}:${ip}`;

    const results = await upstashPipeline([
      ["SET", minuteKey, "0", "NX", "EX", String(RL_WINDOW_SEC * 2)],
      ["INCR", minuteKey],
      ["SET", hourKey, "0", "NX", "EX", "7200"],
      ["INCR", hourKey],
    ]);

    const mCount = Number(results[1]) || 0;
    const hCount = Number(results[3]) || 0;

    if (mCount > maxPerMin || hCount > maxPerHour) {
      return { allowed: false, failClosed: false, reason: "exceeded" };
    }
    return { allowed: true, failClosed: false, reason: "ok" };
  } catch (error) {
    console.error("Rate limit Redis failure:", error?.message || error);
    return { allowed: false, failClosed: true, reason: "redis_failure" };
  }
}

/**
 * استخراج IP العميل — مصدر موثوق على Vercel.
 * Vercel يضع IP الحقيقي في x-forwarded-for (الأول) وx-real-ip
 * ويستبدل أي قيمة يحاول العميل تزويرها بهذه الترويسات.
 */
export function clientIp(req) {
  return (
    (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
    req.headers["x-real-ip"] ||
    req.socket?.remoteAddress ||
    "unknown"
  );
}
