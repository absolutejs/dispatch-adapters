// Static checks only. Never evaluate caller expressions or report option values.
const targets = [
  {
    name: "decodeWhatsAppWebhook",
    from: "@absolutejs/dispatch-whatsapp-cloud",
  },
  {
    name: "verifyWhatsAppChallenge",
    from: "@absolutejs/dispatch-whatsapp-cloud",
  },
  {
    name: "createWhatsAppCloudAdapter",
    methods: ["send"],
    from: "@absolutejs/dispatch-whatsapp-cloud",
    fields: {
      accessToken: "string",
      phoneNumberId: "string",
      graphVersion: "string",
      templateLanguage: "string",
    },
  },
];
function inspectDispatchWhatsappCloud(review, { absent, unknown }) {
  const { call, errors, pending } = review;
  const { get, prod, warnings } = review;
  function numberId(key, value) {
    if (value === unknown) pending.add(key);
    else if (typeof value !== "string" || !/^\d+$/.test(value))
      errors.add("Supply a numeric string for " + key);
  }
  function secret(index, key) {
    const v = call.argumentLiteral(index);
    if (v === unknown) pending.add(key);
    else if (typeof v !== "string" || !v.trim())
      errors.add("Supply nonblank " + key);
    else if (prod) warnings.add("Load " + key + " from private configuration");
  }
  if (call.name === "verifyWhatsAppChallenge") {
    const query = call.argumentLiteral(0);
    if (query !== unknown || call.isArray("$self"))
      errors.add("Supply URLSearchParams for the challenge query");
    else if (call.objectLiteral("$self")) review.callback("get");
    else pending.add("challenge query");
    secret(1, "verifyToken");
    return;
  }
  if (call.name === "decodeWhatsAppWebhook") {
    const bytes = call.argumentLiteral(0);
    if (
      bytes !== unknown ||
      call.isArray("$self") ||
      call.objectLiteral("$self") ||
      call.argumentCallback(0) === true
    )
      errors.add("Pass original Uint8Array request bytes before JSON parsing");
    else pending.add("original rawBody bytes");
    const signature = call.argumentLiteral(1);
    if (signature === unknown) pending.add("signature");
    else if (
      typeof signature !== "string" ||
      !/^sha256=[a-f0-9]{64}$/.test(signature)
    )
      errors.add("Supply the complete X-Hub-Signature-256 header");
    secret(2, "appSecret");
    numberId("phoneNumberId", call.argumentLiteral(3));
    return;
  }
  if (call.method) {
    errors.add("Use Dispatch messaging to authorize WhatsApp sends");
    if (get("sendAt") !== absent || get("privacy") !== absent)
      errors.add("Keep scheduling and retention outside the WhatsApp adapter");
    const fallbacks = call.members("fallbacks", "list");
    if (fallbacks?.length) errors.add("Remove unsupported fallback routes");
    if (get("to.transport") !== unknown && get("to.transport") !== "whatsapp")
      errors.add("Choose whatsapp transport");
    const from = get("from.address"),
      phone = call.receiverLiteral("phoneNumberId");
    if (typeof from === "string" && typeof phone === "string" && from !== phone)
      errors.add("Match the configured sender phoneNumberId");
    const kind = get("content.kind");
    if (kind === "template") {
      review.text("content.id");
      const locale = call.receiverLiteral("templateLanguage");
      if (locale !== unknown && (typeof locale !== "string" || !locale.trim()))
        errors.add("Configure templateLanguage for approved templates");
      const variables = call.members("content.variables", "registry");
      if (variables) {
        const keys = new Set(variables.map((item) => item.name));
        if (variables.some((_, i) => !keys.has(String(i + 1))))
          errors.add("Use consecutive template variables beginning at 1");
      }
    } else if (kind === "text") review.text("content.text");
    else if (kind !== unknown) errors.add("Choose text or template content");
    return;
  }
  review.text("accessToken");
  numberId("phoneNumberId", get("phoneNumberId"));
  const version = get("graphVersion");
  if (version === unknown) pending.add("graphVersion");
  else if (typeof version !== "string" || !/^v\d+\.\d+$/.test(version))
    errors.add("Use a version such as v27.0 for graphVersion");
  review.optionalText("templateLanguage");
  review.callback("fetch", true);
  if (prod && typeof get("accessToken") === "string")
    warnings.add("Load accessToken from private configuration");
  const target = targets.find(
    (entry) => entry.name === call.name && entry.from === call.from,
  );
  for (const [key, kind] of Object.entries(target.fields)) {
    const field = call.argumentField?.(0, key);
    if (!field || field.literal === absent) {
      continue;
    }
    const { literal: value, callback } = field;
    if (value === unknown && callback === unknown) {
      pending.add(key);
      continue;
    }
    const valid = Array.isArray(kind)
      ? kind.includes(value)
      : kind === "function"
        ? callback === true
        : typeof value === kind;
    if (!valid) {
      errors.add(
        "Set " +
          key +
          " to " +
          (Array.isArray(kind) ? "one of " + kind.join(", ") : "a " + kind),
      );
      continue;
    }
  }
}
export default {
  contract: 1,
  check(context) {
    if (!context.reviewSource)
      return [
        {
          id: "source",
          label: "dispatch-whatsapp-cloud diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspectDispatchWhatsappCloud);
  },
};
