const { rateLimit, clientIp } = require("../lib/rate-limit.js");

function sendError(res, status, message) {
  return res.status(status).json({ error: { message } });
}

function parseWaypoint(value) {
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

function durationInSeconds(value) {
  const match = typeof value === "string" && value.match(/^(\d+(?:\.\d+)?)s$/);
  return match ? Number(match[1]) : null;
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

  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    return sendError(
      res,
      503,
      "خدمة المسارات غير مهيأة: أضف GOOGLE_MAPS_API_KEY إلى إعدادات الاستضافة.",
    );
  }

  // Rate Limit موزّع (Upstash Redis) — يُرفض الطلب عند التجاوز أو عند فشل Redis
  const rl = await rateLimit(clientIp(req));
  if (!rl.allowed) {
    return sendError(
      res,
      429,
      rl.failClosed
        ? "الخدمة مزدحمة حاليًا. تحقق من إعدادات الخدمة وحاول لاحقًا."
        : "محاولات كثيرة جدًا. انتظر دقيقة ثم حاول مجددًا.",
    );
  }

  const contentLength = Number(req.headers["content-length"] || 0);
  if (contentLength > 32 * 1024) {
    return sendError(res, 413, "حجم طلب المسار كبير جدًا.");
  }

  const payload =
    typeof req.body === "string"
      ? (() => {
          try {
            return JSON.parse(req.body);
          } catch {
            return null;
          }
        })()
      : req.body;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return sendError(res, 400, "بيانات الطلب غير صالحة.");
  }

  const origin = parseWaypoint(payload.origin);
  const destination = parseWaypoint(payload.destination);
  if (!origin || !destination) {
    return sendError(res, 400, "أدخل نقطة بداية ووجهة صالحتين.");
  }

  try {
    const googleResponse = await fetch(
      "https://routes.googleapis.com/directions/v2:computeRoutes",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": apiKey,
          "X-Goog-FieldMask":
            "routes.description,routes.distanceMeters,routes.duration,routes.staticDuration,routes.routeLabels,routes.legs.steps.navigationInstruction.instructions",
        },
        body: JSON.stringify({
          origin,
          destination,
          travelMode: "DRIVE",
          routingPreference: "TRAFFIC_AWARE",
          computeAlternativeRoutes: true,
          languageCode: "ar",
          units: "METRIC",
        }),
        signal: AbortSignal.timeout(8000),
      },
    );
    const responseBody = await googleResponse.json().catch(() => null);

    if (!googleResponse.ok) {
      const googleError = responseBody?.error;
      console.error(
        "Google Routes returned HTTP",
        googleResponse.status,
        googleError?.status || "",
        googleError?.message || "",
      );
      if (googleResponse.status === 401 || googleResponse.status === 403) {
        return sendError(
          res,
          502,
          "مفتاح Google Routes غير صالح أو مقيّد، أو أن Routes API/الفوترة غير مفعّلة.",
        );
      }
      if (googleResponse.status === 429) {
        return sendError(
          res,
          502,
          "تم تجاوز حصة Google Routes API. تحقق من الحصة والفوترة في Google Cloud.",
        );
      }
      return sendError(
        res,
        502,
        "تعذر حساب المسار. تحقق من إعداد Google Routes API ونقطة الانطلاق والوجهة.",
      );
    }

    const routes = Array.isArray(responseBody?.routes)
      ? responseBody.routes.slice(0, 3)
      : [];
    if (routes.length === 0) {
      return sendError(res, 422, "لم يتم العثور على مسار بين الموقعين.");
    }

    return res.status(200).json({
      routes: routes.map((route, index) => ({
        label:
          route.description ||
          (index === 0 ? "المسار المقترح" : `مسار بديل ${index}`),
        labels: Array.isArray(route.routeLabels) ? route.routeLabels : [],
        distanceMeters: Number(route.distanceMeters) || 0,
        durationSeconds: durationInSeconds(route.duration),
        staticDurationSeconds: durationInSeconds(route.staticDuration),
        stepCount: Array.isArray(route.legs)
          ? route.legs.reduce(
              (count, leg) =>
                count + (Array.isArray(leg.steps) ? leg.steps.length : 0),
              0,
            )
          : 0,
      })),
    });
  } catch (error) {
    console.error("Google Routes request failed:", error.message);
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return sendError(res, 504, "انتهت مهلة حساب المسار. حاول مرة أخرى.");
    }
    return sendError(res, 502, "تعذر الاتصال بخدمة الطرق حاليًا.");
  }
};
