const {
  rateLimit,
  rateLimitFailure,
  clientIp,
} = require("../lib/rate-limit.js");

const VISITOR_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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

function validPlaceKey(value) {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.trim().length <= 500
  );
}

function getSupabaseErrorCode(responseText) {
  try {
    const code = JSON.parse(responseText)?.code;
    return typeof code === "string" ? code : "";
  } catch {
    return "";
  }
}

function getSupabaseErrorMessage(status, code) {
  if (code === "PGRST202" || code === "PGRST203") {
    return "دوال التقييمات غير موجودة أو لم تُحدّث بعد. شغّل supabase_public_ratings.sql في Supabase.";
  }
  if (code === "42501") {
    return "صلاحيات دوال التقييمات غير مكتملة. أعد تشغيل supabase_public_ratings.sql في Supabase.";
  }
  if (code === "PGRST301" || status === 401 || status === 403) {
    return "رفض Supabase مفتاح التقييمات أو الطلب. تحقق من المفتاح anon/publishable وإعدادات المشروع.";
  }
  return `تعذر الاتصال بخدمة التقييمات (HTTP ${status}${code ? `، ${code}` : ""}).`;
}

function isPrivilegedSupabaseKey(key) {
  if (key.startsWith("sb_secret_")) return true;
  const payload = key.split(".")[1];
  if (!payload) return false;

  try {
    return (
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")).role ===
      "service_role"
    );
  } catch {
    return false;
  }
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

  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  const supabaseKey = process.env.SUPABASE_ANON_KEY?.trim();
  if (!supabaseUrl || !supabaseKey) {
    const missingSettings = [
      !supabaseUrl && "SUPABASE_URL",
      !supabaseKey && "SUPABASE_ANON_KEY",
    ].filter(Boolean);
    return sendError(
      res,
      503,
      `إعدادات خدمة التقييمات ناقصة: أضف ${missingSettings.join(" و ")} إلى إعدادات الاستضافة.`,
      "SUPABASE_CONFIG_MISSING",
    );
  }
  if (isPrivilegedSupabaseKey(supabaseKey)) {
    console.error("SUPABASE_ANON_KEY contains a privileged service key.");
    return sendError(
      res,
      500,
      "نوع مفتاح Supabase غير مسموح. استخدم مفتاح anon أو sb_publishable_ فقط.",
      "SUPABASE_KEY_TYPE_INVALID",
    );
  }

  let projectUrl;
  try {
    projectUrl = new URL(supabaseUrl);
  } catch {
    console.error("SUPABASE_URL is invalid.");
    return sendError(
      res,
      500,
      "إعدادات خدمة التقييمات غير صالحة.",
      "SUPABASE_URL_INVALID",
    );
  }
  if (
    projectUrl.protocol !== "https:" ||
    projectUrl.hostname !== "supabase.co" &&
      !projectUrl.hostname.endsWith(".supabase.co")
  ) {
    console.error("SUPABASE_URL must be an HTTPS Supabase project URL.");
    return sendError(
      res,
      500,
      "إعدادات خدمة التقييمات غير صالحة.",
      "SUPABASE_URL_INVALID",
    );
  }

  const payload = parseBody(req.body);
  if (!payload) {
    return sendError(res, 400, "بيانات الطلب غير صالحة.");
  }

  let functionName;
  let rpcPayload;
  if (payload.action === "stats") {
    if (
      !Array.isArray(payload.place_keys) ||
      payload.place_keys.length < 1 ||
      payload.place_keys.length > 100 ||
      !payload.place_keys.every(validPlaceKey)
    ) {
      return sendError(res, 400, "قائمة الأماكن غير صالحة.");
    }
    functionName = "get_public_place_rating_stats";
    rpcPayload = { p_place_keys: payload.place_keys };
  } else if (payload.action === "submit") {
    if (
      !validPlaceKey(payload.place_key) ||
      typeof payload.visitor_id !== "string" ||
      !VISITOR_ID_PATTERN.test(payload.visitor_id) ||
      !Number.isInteger(payload.rating) ||
      payload.rating < 1 ||
      payload.rating > 5
    ) {
      return sendError(res, 400, "بيانات التقييم غير صالحة.");
    }
    functionName = "submit_public_place_rating";
    rpcPayload = {
      p_place_key: payload.place_key.trim(),
      p_visitor_id: payload.visitor_id,
      p_rating: payload.rating,
    };
  } else {
    return sendError(res, 400, "نوع طلب التقييم غير معروف.");
  }

  try {
    const response = await fetch(
      `${projectUrl.origin}/rest/v1/rpc/${functionName}`,
      {
        method: "POST",
        headers: {
          apikey: supabaseKey,
          ...(!supabaseKey.startsWith("sb_publishable_") && {
            Authorization: `Bearer ${supabaseKey}`,
          }),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(rpcPayload),
        signal: AbortSignal.timeout(8000),
      },
    );
    const responseText = await response.text();

    if (!response.ok) {
      const errorCode = getSupabaseErrorCode(responseText);
      console.error(
        `Supabase rating RPC ${functionName} returned HTTP ${response.status}`,
        errorCode || "unknown error code",
      );
      return sendError(
        res,
        502,
        getSupabaseErrorMessage(response.status, errorCode),
        errorCode === "PGRST202" || errorCode === "PGRST203"
          ? "SUPABASE_RPC_MISSING"
          : errorCode === "42501"
            ? "SUPABASE_RPC_PERMISSION_DENIED"
            : response.status === 401 ||
                response.status === 403 ||
                errorCode === "PGRST301"
              ? "SUPABASE_AUTH_FAILED"
              : "SUPABASE_REQUEST_FAILED",
      );
    }

    let data = null;
    if (responseText) {
      try {
        data = JSON.parse(responseText);
      } catch {
        console.error(
          `Supabase rating RPC ${functionName} returned invalid JSON.`,
        );
        return sendError(
          res,
          502,
          "استجابة خدمة التقييمات غير صالحة.",
          "SUPABASE_INVALID_RESPONSE",
        );
      }
    }

    return res.status(200).json({ data });
  } catch (error) {
    console.error("Supabase ratings request failed:", error.name || "Error");
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return sendError(
        res,
        504,
        "انتهت مهلة خدمة التقييمات. حاول مرة أخرى.",
        "SUPABASE_TIMEOUT",
      );
    }
    return sendError(
      res,
      502,
      "تعذر الاتصال بخدمة التقييمات حاليًا.",
      "SUPABASE_UNAVAILABLE",
    );
  }
};
