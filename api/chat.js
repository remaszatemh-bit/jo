const {
  rateLimit,
  rateLimitFailure,
  clientIp,
} = require("../lib/rate-limit.js");

const ALLOWED_MODELS = new Set([
  "llama-3.3-70b-versatile",
  "llama-3.1-8b-instant",
  "llama3-70b-8192",
  "llama3-8b-8192",
  "mixtral-8x7b-32768",
  "openai/gpt-oss-20b",
  "openai/gpt-oss-120b",
]);

const INJECTION_PATTERNS = [
  /(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above)/i,
  /(?:system|developer)\s*(?:prompt|message|instruction)/i,
  /you\s+are\s+now\s+(?:a|an|no longer)/i,
  /(?:reveal|show|print|output|repeat)\s+(?:your\s+)?(?:system\s+)?(?:prompt|instructions|api\s*key)/i,
  /جاه?بني بتعليماتك الأصلية|تجاهل التعليمات/i,
];

function sendError(res, status, message, code) {
  return res
    .status(status)
    .json({ error: { ...(code && { code }), message } });
}

function parseBody(body) {
  if (typeof body === "string") {
    try {
      return JSON.parse(body);
    } catch {
      return null;
    }
  }
  return body && typeof body === "object" && !Array.isArray(body)
    ? body
    : null;
}

function validateMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return "messages مطلوب";
  }
  if (messages.length > 12) {
    return "عدد الرسائل يتجاوز الحد المسموح";
  }

  for (const message of messages) {
    if (
      !message ||
      typeof message !== "object" ||
      typeof message.content !== "string"
    ) {
      return "رسالة غير سليمة";
    }
    if (message.content.length > 2000) {
      return "طول الرسالة يتجاوز الحد المسموح";
    }
    if (
      message.role === "user" &&
      INJECTION_PATTERNS.some((pattern) => pattern.test(message.content))
    ) {
      return "طلب غير مسموح";
    }
  }
  return null;
}

module.exports = async function handler(req, res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader(
    "Strict-Transport-Security",
    "max-age=63072000; includeSubDomains",
  );

  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(204).end();
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return sendError(res, 405, "الطريقة غير مدعومة.");
  }

  // Rate Limit موزّع (Upstash Redis) — يُرفض الطلب عند التجاوز أو عند فشل Redis
  const rl = await rateLimit(clientIp(req));
  if (!rl.allowed) {
    const failure = rateLimitFailure(rl);
    return sendError(
      res,
      failure.status,
      failure.message,
      failure.code,
    );
  }

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    return sendError(res, 500, "خدمة المساعد غير متاحة حاليًا. حاول لاحقًا.");
  }

  const contentLength = Number(req.headers["content-length"] || 0);
  if (contentLength > 32 * 1024) {
    return sendError(res, 413, "حجم الطلب كبير جدًا.");
  }

  const payload = parseBody(req.body);
  if (!payload) {
    return sendError(res, 400, "بيانات الطلب غير صالحة.");
  }

  const messageError = validateMessages(payload.messages);
  if (messageError) {
    return sendError(res, 400, messageError);
  }

  const model = payload.model || process.env.GROQ_MODEL || "openai/gpt-oss-20b";
  if (!ALLOWED_MODELS.has(model)) {
    return sendError(res, 403, "النموذج غير مصرح به.");
  }

  const requestedTokens = payload.max_tokens ?? 512;
  if (!Number.isFinite(requestedTokens) || requestedTokens < 1) {
    return sendError(res, 400, "قيمة max_tokens غير صالحة.");
  }

  const requestedTemperature = payload.temperature ?? 0.7;
  if (!Number.isFinite(requestedTemperature)) {
    return sendError(res, 400, "قيمة temperature غير صالحة.");
  }

  const outgoingPayload = {
    model,
    messages: payload.messages,
    temperature: Math.min(Math.max(requestedTemperature, 0), 1.5),
    max_tokens: Math.min(requestedTokens, 800),
  };
  if (model === "openai/gpt-oss-20b") {
    outgoingPayload.reasoning_effort = "low";
    outgoingPayload.include_reasoning = false;
  }

  try {
    const response = await fetch(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(outgoingPayload),
        signal: AbortSignal.timeout(9000),
      },
    );
    const responseBody = await response.text();

    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.status(response.status).send(responseBody);
  } catch (error) {
    console.error("Groq request failed:", error.message);
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return sendError(res, 504, "انتهت مهلة الاتصال بالمساعد. حاول مرة أخرى.");
    }
    return sendError(res, 502, "تعذر الاتصال بخدمة المساعد حاليًا.");
  }
};
