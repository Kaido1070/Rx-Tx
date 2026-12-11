export function retryDelay(value, now = Date.now()) {
  if (!value) return null;
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - now) / 1000);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds, 86400) : null;
}

export function classify(response, html = "") {
  if (response.headers.get("cf-mitigated") === "challenge" ||
      /<title[^>]*>\s*(?:just a moment|attention required)/i.test(html) ||
      /id=["']challenge-form["']/i.test(html)) return "UPSTREAM_CHALLENGE";
  if (response.status === 429) return "UPSTREAM_RATE_LIMITED";
  if (response.status === 401 || response.status === 403 || /<title[^>]*>\s*access denied/i.test(html)) return "UPSTREAM_BLOCKED";
  if (response.status >= 300 && response.status < 400) return "UPSTREAM_REDIRECT";
  if (!response.ok) return "UPSTREAM_HTTP_" + response.status;
  return null;
}

export function recovery(code, retryAfterSeconds = null) {
  const messages = {
    UPSTREAM_CHALLENGE: "المصدر يطلب تحقق Cloudflare من اتصال الخادم. فتح المصدر في متصفحك لا يفتح اتصال الخادم تلقائيًا.",
    UPSTREAM_BLOCKED: "المصدر رفض اتصال الخادم. يلزم مراجعة صلاحيات التكامل مع إدارة المصدر.",
    UPSTREAM_RATE_LIMITED: "المصدر حدّ الطلبات. انتظر قبل إعادة الفحص.",
    UPSTREAM_REDIRECT: "المصدر أعاد توجيه الطلب. يلزم التأكد من المسار المعتمد.",
    SOURCE_APPROVAL_REQUIRED: "التكامل غير مفعّل. يلزم تصريح إدارة المصدر ثم ضبط إعداد النشر.",
    TIMEOUT: "انتهت مهلة الاتصال بالمصدر.",
    UPSTREAM_ERROR: "تعذر الاتصال بالمصدر.",
    UNEXPECTED_CONTENT_TYPE: "رد المصدر ليس صفحة HTML متوقعة."
  };
  return {
    code, message: messages[code] || "تعذر إكمال الطلب من المصدر.",
    sourceUrl: "https://fareeqx.com/",
    retryAfterSeconds,
    steps: code === "UPSTREAM_RATE_LIMITED"
      ? ["انتظر المدة الموضحة ثم أعد الفحص يدويًا.", "خفض الطلبات المتزامنة واستخدم التخزين المؤقت."]
      : ["افتح المصدر مباشرة للاستخدام في متصفحك.", "إذا استمر رفض الخادم: اطلب API معتمدًا أو سماحًا محدودًا لاتصال التكامل من إدارة المصدر.", "إذا كنت تدير حماية المصدر: راجع سجل Cloudflare باستخدام Ray ID والوقت الظاهرين."]
  };
}
