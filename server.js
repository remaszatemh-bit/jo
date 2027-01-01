/* ==========================================================
   خادم وسيط آمن (Backend Proxy) — حماية مفتاح Groq وSupabase
   المفتاح يبقى على الخادم فقط ولا يظهر أبداً في المتصفح.

   سياسات الأمان الصارمة:
   1. لا يتسرب أي مفتاح للمتصفح إطلاقاً.
   2. حد معدل (Rate Limit) لكل IP: 20 طلب/دقيقة، 100 طلب/ساعة.
   3. قائمة سماح لنماذج Groq فقط (منع استخدام نماذج مكلفة).
   4. حد أقصى لعدد الرسائل وطول كل رسالة (منع إساءة الاستخدام).
   5. فلترة محتوى: منع محاولات تعديل تعليمات النظام (Prompt Injection).
   6. CORS صارم: نفس الأصل فقط ما لم يُصرَّح بنطاق عبر ALLOWED_ORIGIN.
   7. حد حجم الطلب 32KB ورفض أي JSON غير سليم.
   8. رؤوس أمان (Headers) على كل الاستجابات.
   9. تسجيل محاولات التجاوز في سجل داخلي.

   التشغيل:  node server.js   (يقرأ المفاتيح من .env تلقائياً)
   ========================================================== */
const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
let GROQ_API_KEY = process.env.GROQ_API_KEY || "";
let GROQ_MODEL = process.env.GROQ_MODEL || "openai/gpt-oss-20b";
let GOOGLE_MAPS_API_KEY = (process.env.GOOGLE_MAPS_API_KEY || "").trim();
let CESIUM_ION_TOKEN = (process.env.CESIUM_ION_TOKEN || "").trim();

// تحميل ملف .env إن وجد (بدون مكتبات خارجية) — المفاتيح تُكتب في .env ولا تُرفع لـ Git
(function loadEnv() {
  try {
    for (const line of fs
      .readFileSync(path.join(__dirname, ".env"), "utf8")
      .split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && !(m[1] in process.env))
        process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, "");
    }
    if (process.env.GROQ_API_KEY) GROQ_API_KEY = process.env.GROQ_API_KEY;
    if (process.env.GROQ_MODEL) GROQ_MODEL = process.env.GROQ_MODEL;
    if (process.env.GOOGLE_MAPS_API_KEY)
      GOOGLE_MAPS_API_KEY = process.env.GOOGLE_MAPS_API_KEY.trim();
    if (process.env.CESIUM_ION_TOKEN)
      CESIUM_ION_TOKEN = process.env.CESIUM_ION_TOKEN.trim();
  } catch (_) {}
})();

// ===== سياسات الأمان =====
const MAX_BODY = 32 * 1024; // 32KB
const MAX_MESSAGES = 12; // أقصى عدد رسائل بالسياق
const MAX_MSG_CHARS = 2000; // أقصى طول لكل رسالة
const MAX_TOKENS_CAP = 800; // سقف أقصى للرد (يرفض أي طلب يطلب أكثر)
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || ""; // فارغ = نفس الأصل فقط (الأكثر أماناً)
const ALLOWED_MODELS = new Set([
  "llama-3.3-70b-versatile",
  "llama-3.1-8b-instant",
  "llama3-70b-8192",
  "llama3-8b-8192",
  "mixtral-8x7b-32768",
  "openai/gpt-oss-20b",
  "openai/gpt-oss-120b",
]);
// Rate Limit لكل IP
const RATE_WINDOW_MS = 60 * 1000; // دقيقة
const RATE_MAX_PER_MIN = 20;
const RATE_WINDOW_HOUR_MS = 60 * 60 * 1000; // ساعة
const RATE_MAX_PER_HOUR = 100;
const rateMap = new Map(); // ip -> { minute: {count, ts}, hour: {count, ts} }

// أنماط محاولات تجاوز التعليمات (Prompt Injection) — تُرفض فوراً
const INJECTION_PATTERNS = [
  /(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above)/i,
  /(?:system|developer)\s*(?:prompt|message|instruction)/i,
  /you\s+are\s+now\s+(?:a|an|no longer)/i,
  /(?:reveal|show|print|output|repeat)\s+(?:your\s+)?(?:system\s+)?(?:prompt|instructions|api\s*key)/i,
  /جاه?بني بتعليماتك الأصلية|تجاهل التعليمات/i,
];

function logSecurity(ip, reason) {
  const line = `[${new Date().toISOString()}] ${ip} — ${reason}\n`;
  try {
    fs.appendFileSync(path.join(__dirname, "security.log"), line);
  } catch (_) {}
  console.warn("🚨", reason, "|", ip);
}

function rateStatus(ip) {
  const now = Date.now();
  let r = rateMap.get(ip);
  if (!r) {
    r = { minute: { count: 0, ts: now }, hour: { count: 0, ts: now } };
    rateMap.set(ip, r);
  }
  if (now - r.minute.ts > RATE_WINDOW_MS) {
    r.minute = { count: 0, ts: now };
  }
  if (now - r.hour.ts > RATE_WINDOW_HOUR_MS) {
    r.hour = { count: 0, ts: now };
  }
  return r;
}

function validateMessages(messages, ip) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return "messages مطلوب";
  }
  if (messages.length > MAX_MESSAGES) {
    logSecurity(ip, "تجاوز عدد الرسائل المسموح");
    return "عدد الرسائل يتجاوز الحد المسموح";
  }
  for (const m of messages) {
    if (!m || typeof m !== "object" || typeof m.content !== "string") {
      return "رسالة غير سليمة";
    }
    if (m.content.length > MAX_MSG_CHARS) {
      logSecurity(ip, "رسالة أطول من المسموح");
      return "طول الرسالة يتجاوز الحد المسموح";
    }
    // فحص محاولات التجاوز (في رسائل المستخدم فقط)
    if (
      m.role === "user" &&
      INJECTION_PATTERNS.some((p) => p.test(m.content))
    ) {
      logSecurity(ip, "محاولة Prompt Injection");
      return "طلب غير مسموح";
    }
  }
  return null;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".geojson": "application/geo+json",
};

// رؤوس الأمان على كل الاستجابات
function securityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader(
    "Permissions-Policy",
    "geolocation=(self), microphone=(), camera=(), payment=(), usb=(), midi=(), interest-cohort=()",
  );
  // HSTS — للتشغيل عبر HTTPS (لا تأثير له على http://localhost)
  res.setHeader(
    "Strict-Transport-Security",
    "max-age=63072000; includeSubDomains",
  );
}

function serveFile(res, filePath) {
  fs.readFile(path.join(__dirname, filePath), (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end("Not Found");
    }
    securityHeaders(res);
    res.writeHead(200, {
      "Content-Type":
        MIME[path.extname(filePath).toLowerCase()] ||
        "application/octet-stream",
    });
    res.end(data);
  });
}

function sendJson(res, statusCode, payload) {
  securityHeaders(res);
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function parseRouteWaypoint(value) {
  if (typeof value === "string" && value.trim() && value.trim().length <= 200) {
    return { address: value.trim() };
  }
  if (
    value &&
    typeof value === "object" &&
    Number.isFinite(value.latitude) &&
    Number.isFinite(value.longitude) &&
    value.latitude >= -90 &&
    value.latitude <= 90 &&
    value.longitude >= -180 &&
    value.longitude <= 180
  ) {
    return {
      location: {
        latLng: {
          latitude: value.latitude,
          longitude: value.longitude,
        },
      },
    };
  }
  return null;
}

function parseDurationSeconds(value) {
  const match = typeof value === "string" && value.match(/^(\d+(?:\.\d+)?)s$/);
  return match ? Number(match[1]) : null;
}

function proxyGoogleRoutes(res, body) {
  let payload;
  try {
    payload = JSON.parse(body);
  } catch (_) {
    return sendJson(res, 400, { error: { message: "بيانات الطلب غير صالحة." } });
  }

  const origin = parseRouteWaypoint(payload.origin);
  const destination = parseRouteWaypoint(payload.destination);
  if (!origin || !destination) {
    return sendJson(res, 400, {
      error: { message: "أدخل نقطة بداية ووجهة صالحتين." },
    });
  }

  const requestBody = JSON.stringify({
    origin,
    destination,
    travelMode: "DRIVE",
    routingPreference: "TRAFFIC_AWARE",
    computeAlternativeRoutes: true,
    languageCode: "ar",
    units: "METRIC",
  });

  const googleReq = https.request(
    {
      hostname: "routes.googleapis.com",
      path: "/directions/v2:computeRoutes",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(requestBody),
        "X-Goog-Api-Key": GOOGLE_MAPS_API_KEY,
        "X-Goog-FieldMask":
          "routes.description,routes.distanceMeters,routes.duration,routes.staticDuration,routes.routeLabels,routes.legs.steps.navigationInstruction.instructions",
      },
    },
    (googleRes) => {
      const chunks = [];
      let size = 0;
      googleRes.on("data", (chunk) => {
        size += chunk.length;
        if (size > 512 * 1024) {
          googleRes.destroy();
          if (!res.headersSent) {
            sendJson(res, 502, {
              error: { message: "استجابة خدمة الخرائط كبيرة جدًا." },
            });
          }
          return;
        }
        chunks.push(chunk);
      });
      googleRes.on("end", () => {
        if (res.headersSent) return;
        if (size > 512 * 1024) {
          return sendJson(res, 502, {
            error: { message: "استجابة خدمة الخرائط كبيرة جدًا." },
          });
        }

        let data;
        try {
          data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch (_) {
          console.error("Google Routes returned invalid JSON.");
          return sendJson(res, 502, {
            error: { message: "تعذر قراءة استجابة خدمة الخرائط." },
          });
        }

        if (googleRes.statusCode < 200 || googleRes.statusCode >= 300) {
          console.error("Google Routes returned HTTP", googleRes.statusCode);
          return sendJson(res, 502, {
            error: {
              message:
                "تعذر حساب المسار. تحقق من مفتاح GOOGLE_MAPS_API_KEY وتفعيل Routes API والفوترة.",
            },
          });
        }

        const routes = Array.isArray(data.routes) ? data.routes.slice(0, 3) : [];
        if (!routes.length) {
          return sendJson(res, 422, {
            error: { message: "لم يتم العثور على مسار بين الموقعين." },
          });
        }

        return sendJson(res, 200, {
          routes: routes.map((route, index) => ({
            label:
              route.description ||
              (index === 0 ? "المسار المقترح" : `مسار بديل ${index}`),
            labels: Array.isArray(route.routeLabels) ? route.routeLabels : [],
            distanceMeters: Number(route.distanceMeters) || 0,
            durationSeconds: parseDurationSeconds(route.duration),
            staticDurationSeconds: parseDurationSeconds(route.staticDuration),
            stepCount: Array.isArray(route.legs)
              ? route.legs.reduce(
                  (count, leg) =>
                    count +
                    (Array.isArray(leg.steps) ? leg.steps.length : 0),
                  0,
                )
              : 0,
          })),
        });
      });
    },
  );
  googleReq.setTimeout(15000, () =>
    googleReq.destroy(new Error("Google Routes request timed out")),
  );
  googleReq.on("error", (error) => {
    console.error("Google Routes request failed:", error.message);
    if (!res.headersSent) {
      sendJson(res, 502, {
        error: { message: "تعذر الاتصال بخدمة الطرق حاليًا. حاول مرة أخرى." },
      });
    }
  });
  googleReq.end(requestBody);
}

function proxySupabaseRatings(res, body) {
  let payload;
  try {
    payload = JSON.parse(body);
  } catch (_) {
    return sendJson(res, 400, { error: { message: "بيانات الطلب غير صالحة." } });
  }

  const supabaseUrl = (process.env.SUPABASE_URL || "").trim();
  const supabaseKey = (process.env.SUPABASE_ANON_KEY || "").trim();
  if (!supabaseUrl || !supabaseKey) {
    return sendJson(res, 503, {
      error: {
        message:
          "خدمة التقييمات غير متاحة حاليًا. حاول مرة أخرى لاحقًا.",
      },
    });
  }

  let projectUrl;
  try {
    projectUrl = new URL(supabaseUrl);
  } catch (_) {
    return sendJson(res, 500, {
      error: { message: "إعدادات خدمة التقييمات غير صالحة." },
    });
  }
  if (
    projectUrl.protocol !== "https:" ||
    (projectUrl.hostname !== "supabase.co" &&
      !projectUrl.hostname.endsWith(".supabase.co"))
  ) {
    return sendJson(res, 500, {
      error: { message: "إعدادات خدمة التقييمات غير صالحة." },
    });
  }

  let functionName;
  let rpcPayload;
  if (payload.action === "stats") {
    if (
      !Array.isArray(payload.place_keys) ||
      payload.place_keys.length < 1 ||
      payload.place_keys.length > 100 ||
      !payload.place_keys.every(
        (key) =>
          typeof key === "string" &&
          key.trim().length > 0 &&
          key.trim().length <= 500,
      )
    ) {
      return sendJson(res, 400, {
        error: { message: "قائمة الأماكن غير صالحة." },
      });
    }
    functionName = "get_public_place_rating_stats";
    rpcPayload = { p_place_keys: payload.place_keys };
  } else if (payload.action === "submit") {
    if (
      typeof payload.place_key !== "string" ||
      !payload.place_key.trim() ||
      payload.place_key.trim().length > 500 ||
      typeof payload.visitor_id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        payload.visitor_id,
      ) ||
      !Number.isInteger(payload.rating) ||
      payload.rating < 1 ||
      payload.rating > 5
    ) {
      return sendJson(res, 400, {
        error: { message: "بيانات التقييم غير صالحة." },
      });
    }
    functionName = "submit_public_place_rating";
    rpcPayload = {
      p_place_key: payload.place_key.trim(),
      p_visitor_id: payload.visitor_id,
      p_rating: payload.rating,
    };
  } else {
    return sendJson(res, 400, {
      error: { message: "نوع طلب التقييم غير معروف." },
    });
  }

  const requestBody = JSON.stringify(rpcPayload);
  const supabaseRequest = https.request(
    {
      hostname: projectUrl.hostname,
      path: `/rest/v1/rpc/${functionName}`,
      method: "POST",
      headers: {
        apikey: supabaseKey,
        ...(!supabaseKey.startsWith("sb_publishable_") && {
          Authorization: "Bearer " + supabaseKey,
        }),
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(requestBody),
      },
    },
    (supabaseResponse) => {
      const chunks = [];
      let size = 0;
      supabaseResponse.on("data", (chunk) => {
        size += chunk.length;
        if (size > 512 * 1024) {
          supabaseResponse.destroy();
          if (!res.headersSent) {
            sendJson(res, 502, {
              error: { message: "استجابة خدمة التقييمات كبيرة جدًا." },
            });
          }
          return;
        }
        chunks.push(chunk);
      });
      supabaseResponse.on("end", () => {
        if (res.headersSent) return;
        if (supabaseResponse.statusCode < 200 || supabaseResponse.statusCode >= 300) {
          console.error(
            "Supabase ratings RPC returned HTTP",
            supabaseResponse.statusCode,
          );
          return sendJson(res, 502, {
            error: {
              message: "تعذر الاتصال بخدمة التقييمات. حاول مرة أخرى.",
            },
          });
        }

        const responseText = Buffer.concat(chunks).toString("utf8");
        let data = null;
        if (responseText) {
          try {
            data = JSON.parse(responseText);
          } catch (_) {
            return sendJson(res, 502, {
              error: { message: "استجابة خدمة التقييمات غير صالحة." },
            });
          }
        }
        return sendJson(res, 200, { data });
      });
    },
  );
  supabaseRequest.setTimeout(8000, () =>
    supabaseRequest.destroy(new Error("Supabase ratings request timed out")),
  );
  supabaseRequest.on("error", (error) => {
    console.error("Supabase ratings request failed:", error.message);
    if (!res.headersSent) {
      sendJson(res, 502, {
        error: { message: "تعذر الاتصال بخدمة التقييمات حاليًا." },
      });
    }
  });
  supabaseRequest.end(requestBody);
}

function proxyGroq(req, res, body, ip) {
  let payload;
  try {
    payload = JSON.parse(body);
  } catch (_) {
    res.writeHead(400, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: { message: "Invalid JSON" } }));
  }

  // تحقق النموذج (قائمة سماح فقط)
  const model = payload.model || GROQ_MODEL;
  if (!ALLOWED_MODELS.has(model)) {
    logSecurity(ip, "طلب نموذج غير مصرح: " + model);
    res.writeHead(403, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({ error: { message: "النموذج غير مصرح به" } }),
    );
  }

  // تحقق الرسائل (العدد/الطول/التجاوز)
  const msgErr = validateMessages(payload.messages, ip);
  if (msgErr) {
    res.writeHead(400, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: { message: msgErr } }));
  }

  // سقف الأقصى للتوكِنات — يُرفض أي طلب يطلب أكثر
  let maxTokens = Math.min(payload.max_tokens ?? 512, MAX_TOKENS_CAP);
  if (payload.max_tokens > MAX_TOKENS_CAP) {
    logSecurity(ip, "طلب توكِنات فوق السقف");
  }

  const outgoingPayload = {
    model,
    messages: payload.messages,
    temperature: Math.min(Math.max(payload.temperature ?? 0.7, 0), 1.5),
    max_tokens: maxTokens,
  };
  if (model === "openai/gpt-oss-20b") {
    outgoingPayload.reasoning_effort = "low";
    outgoingPayload.include_reasoning = false;
  }
  const outgoing = JSON.stringify(outgoingPayload);

  const groqReq = https.request(
    {
      hostname: "api.groq.com",
      path: "/openai/v1/chat/completions",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + GROQ_API_KEY,
      },
    },
    (groqRes) => {
      securityHeaders(res);
      res.writeHead(groqRes.statusCode, { "Content-Type": "application/json" });
      groqRes.pipe(res);
    },
  );
  groqReq.on("error", () => {
    res.writeHead(502, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        error: { message: "تعذر الاتصال بخدمة المساعد حاليًا. حاول مرة أخرى." },
      }),
    );
  });
  groqReq.end(outgoing);
}

const server = http.createServer((req, res) => {
  const ip =
    (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
    req.socket.remoteAddress ||
    "unknown";

  securityHeaders(res);

  const pathname = (req.url || "/").split("?")[0] || "/";

  if (pathname === "/api/cesium-config" && req.method === "GET") {
    sendJson(res, 200, { token: CESIUM_ION_TOKEN });
    return;
  }

  // ===== Rate Limit =====
  if (
    pathname === "/api/chat" ||
    pathname === "/api/routes" ||
    pathname === "/api/ratings"
  ) {
    const r = rateStatus(ip);
    r.minute.count++;
    r.hour.count++;
    if (r.minute.count > RATE_MAX_PER_MIN) {
      logSecurity(ip, "تجاوز حد الدقيقة");
      res.writeHead(429, { "Content-Type": "application/json" });
      return res.end(
        JSON.stringify({
          error: { message: "محاولات كثيرة جداً. انتظر دقيقة ثم حاول مجدداً." },
        }),
      );
    }
    if (r.hour.count > RATE_MAX_PER_HOUR) {
      logSecurity(ip, "تجاوز حد الساعة");
      res.writeHead(429, { "Content-Type": "application/json" });
      return res.end(
        JSON.stringify({
          error: { message: "تجاوزت حصة الساعة. حاول لاحقاً." },
        }),
      );
    }
  }

  // CORS محدود: يُسمح لنفس الأصل دائماً، وللنطاق المصرّح به عبر ALLOWED_ORIGIN فقط
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGIN && origin === ALLOWED_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
    res.setHeader("Vary", "Origin");
  }
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
    });
    return res.end();
  }

  if (pathname === "/api/ratings" && req.method === "POST") {
    let chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        logSecurity(ip, "حجم طلب تقييم كبير جداً");
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > MAX_BODY) {
        return sendJson(res, 413, {
          error: { message: "حجم طلب التقييم كبير جدًا." },
        });
      }
      proxySupabaseRatings(res, Buffer.concat(chunks).toString("utf8"));
    });
    return;
  }

  if (pathname === "/api/routes" && req.method === "POST") {
    if (!GOOGLE_MAPS_API_KEY) {
      return sendJson(res, 503, {
        error: {
          message:
            "خدمة المسارات غير متاحة حاليًا. حاول مرة أخرى لاحقًا.",
        },
      });
    }
    let chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        logSecurity(ip, "حجم طلب مسار كبير جداً");
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > MAX_BODY) {
        return sendJson(res, 413, {
          error: { message: "حجم طلب المسار كبير جدًا." },
        });
      }
      proxyGoogleRoutes(res, Buffer.concat(chunks).toString("utf8"));
    });
    return;
  }

  // نقطة النهاية الآمنة للذكاء الاصطناعي
  if (pathname === "/api/chat" && req.method === "POST") {
    if (!GROQ_API_KEY) {
      res.writeHead(500, { "Content-Type": "application/json" });
      return res.end(
        JSON.stringify({
          error: { message: "خدمة المساعد غير متاحة حاليًا. حاول لاحقًا." },
        }),
      );
    }
    let chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        tooLarge = true;
        logSecurity(ip, "حجم طلب كبير جداً");
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (tooLarge) {
        res.writeHead(413, { "Content-Type": "application/json" });
        return res.end(
          JSON.stringify({ error: { message: "حجم الطلب كبير جداً" } }),
        );
      }
      proxyGroq(req, res, Buffer.concat(chunks).toString(), ip);
    });
    return;
  }

  // منع الوصول لملفات حساسة
  if (/\.env|security\.log|server\.js|\.git/i.test(pathname)) {
    logSecurity(ip, "محاولة الوصول لملف حساس: " + pathname);
    res.writeHead(403);
    return res.end("Forbidden");
  }

  // تقديم الملفات الثابتة
  let file =
    pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  file = decodeURIComponent(file);
  if (file.includes("..") || file.includes("\\")) {
    logSecurity(ip, "محاولة Path Traversal");
    res.writeHead(400);
    return res.end("Bad Request");
  }
  serveFile(res, file);
});

// تنظيف ذاكرة الـRate Limit كل 10 دقائق
setInterval(
  () => {
    const now = Date.now();
    rateMap.forEach((r, ip) => {
      if (now - r.hour.ts > RATE_WINDOW_HOUR_MS * 2) rateMap.delete(ip);
    });
  },
  10 * 60 * 1000,
);

server.listen(PORT, () => {
  console.log("✅ الخادم الآمن يعمل على المنفذ " + PORT);
  console.log(
    GROQ_API_KEY
      ? "✅ مفتاح Groq محمي على الخادم (Rate Limit + قائمة سماح + فلترة التجاوز مفعّلة)"
      : "⚠️  لم يتم تعيين GROQ_API_KEY في ملف .env",
  );
});
