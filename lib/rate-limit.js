/* ==========================================================
   Rate Limit موزّع على Vercel Serverless — عبر Upstash Redis
   (REST API — بدون مكتبات خارجية)

   • عدّادات مشتركة بين كل الـ instances (Redis واحد)
   • فشل Redis أو غياب المتغيرات → رفض الطلب (Fail-Closed)
   • ذرّية: MULTI/EXEC عبر /multi-exec (وليس pipeline — الـpipeline غير ذري في Upstash)
   • مصدر IP: x-forwarded-for (يضيفه Vercel ولا يمكن للعميل تزويره — Vercel يستبدل أي قيمة يرسلها العميل)

   متغيرات البيئة المطلوبة في Vercel:
       UPSTASH_REDIS_REST_URL
       UPSTASH_REDIS_REST_TOKEN
   ========================================================== */

const RL_WINDOW_SEC = 60; // نافذة الدقيقة
const RL_MAX_PER_MIN = 20;
const RL_MAX_PER_HOUR = 100;

function getUpstashConfig() {
  const rawUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!rawUrl && !token) return { config: null, issue: "missing_both" };
  if (!rawUrl) return { config: null, issue: "missing_url" };
  if (!token) return { config: null, issue: "missing_token" };

  try {
    const url = new URL(rawUrl);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return { config: null, issue: "invalid_url" };
    }
    return {
      config: { url: url.href.replace(/\/+$/, ""), token },
      issue: null,
    };
  } catch {
    return { config: null, issue: "invalid_url" };
  }
}

async function upstashTransaction(config, commands) {
  const res = await fetch(`${config.url}/multi-exec`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(commands),
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) {
    console.error("Upstash REST request failed with HTTP", res.status);
    throw new Error("Upstash REST request failed");
  }
  const data = await res.json();
  if (!Array.isArray(data) || data.length < commands.length) {
    throw new Error("Upstash transaction returned unexpected shape");
  }
  // فحص أخطاء كل أمر داخل المعاملة — الأمر الفاشل (error) يُلقي استثناءً
  for (let i = 0; i < data.length; i++) {
    if (data[i] && data[i].error) {
      throw new Error(`Upstash command ${i} failed`);
    }
  }
  return data.map((r) => r?.result);
}

/**
 * يُرجع { allowed, failClosed, reason }.
 * - غير مهيأ أو فشل/مهلة → allowed:false مع failClosed:true (رفض آمن دائماً)
 * - ذرّية: MULTI/EXEC (multi-exec) — أوامر أخرى من عملاء آخرين لا تتخلل التنفيذ
 * - ضمان TTL: SET NX EX يُنشئ المفتاح مع TTL في نفس الأمر الذري — لا يمكن وجود مفتاح بلا TTL
 */
async function rateLimit(
  ip,
  { maxPerMin = RL_MAX_PER_MIN, maxPerHour = RL_MAX_PER_HOUR } = {},
) {
  const { config, issue } = getUpstashConfig();
  if (!config) {
    console.error("Rate limit Upstash configuration issue:", issue);
    return {
      allowed: false,
      failClosed: true,
      reason: "not_configured",
      configIssue: issue,
    };
  }

  try {
    const now = Math.floor(Date.now() / 1000);
    const minuteBucket = Math.floor(now / RL_WINDOW_SEC);
    const hourBucket = Math.floor(now / 3600);
    const minuteKey = `rl:m:${minuteBucket}:${ip}`;
    const hourKey = `rl:h:${hourBucket}:${ip}`;

    // MULTI/EXEC ذري: SET NX EX يضمن TTL من اللحظة الأولى، INCR يُرجع العدد بعدنا
    const results = await upstashTransaction(config, [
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
    // فشل اتصال / مهلة / استجابة غير متوقعة → رفض آمن
    console.error("Rate limit Redis failure:", error?.name || "Error");
    return { allowed: false, failClosed: true, reason: "redis_failure" };
  }
}

/**
 * استخراج IP العميل — مصدر موثوق على Vercel.
 * Vercel يضع IP الحقيقي في x-forwarded-for (الأول) وx-real-ip
 * ويستبدل أي قيمة يحاول العميل تزويرها بهذه الترويسات.
 */
function clientIp(req) {
  return (
    (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
    req.headers["x-real-ip"] ||
    req.socket?.remoteAddress || // احتياط للتشغيل المحلي خارج Vercel
    "unknown"
  );
}

function rateLimitFailure(result) {
  if (result.reason === "exceeded") {
    return {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: "محاولات كثيرة جدًا. انتظر دقيقة ثم حاول مجددًا.",
    };
  }
  if (result.reason === "not_configured") {
    const configMessages = {
      missing_both:
        "إعدادات Upstash ناقصة: أضف UPSTASH_REDIS_REST_URL وUPSTASH_REDIS_REST_TOKEN إلى بيئة Production.",
      missing_url:
        "إعداد Upstash ناقص: أضف UPSTASH_REDIS_REST_URL إلى بيئة Production.",
      missing_token:
        "إعداد Upstash ناقص: أضف UPSTASH_REDIS_REST_TOKEN إلى بيئة Production.",
      invalid_url:
        "عنوان UPSTASH_REDIS_REST_URL غير صالح؛ يجب أن يكون عنوان HTTPS دون بيانات اعتماد أو query string.",
    };
    return {
      status: 503,
      code:
        result.configIssue === "invalid_url"
          ? "UPSTASH_URL_INVALID"
          : "UPSTASH_CONFIG_MISSING",
      message:
        configMessages[result.configIssue] ||
        "إعدادات Upstash غير صالحة. راجع متغيرات البيئة في Vercel.",
    };
  }
  return {
    status: 503,
    code: "UPSTASH_UNAVAILABLE",
    message:
      "تعذر الاتصال بخدمة تحديد الطلبات. تحقق من إعدادات Upstash وسجلات Vercel.",
  };
}

module.exports = { rateLimit, rateLimitFailure, clientIp };
