// Static checks only. Never evaluate caller expressions or report option values.
const targets = [
  { name: "drainVonageWebhookInbox", from: "@absolutejs/dispatch-vonage" },
  {
    name: "inspectVonageMessagingReadiness",
    from: "@absolutejs/dispatch-vonage",
  },
  {
    name: "checkVonageMessagingReadiness",
    from: "@absolutejs/dispatch-vonage",
  },
  {
    name: "createVonageReadinessHealthCheck",
    from: "@absolutejs/dispatch-vonage/health",
  },
  {
    name: "createVonageRegistrationManager",
    from: "@absolutejs/dispatch-vonage",
    methods: ["inspect", "linkNumber", "registerBrand", "registerCampaign"],
  },
  {
    name: "createVonageRcsCapabilityManager",
    from: "@absolutejs/dispatch-vonage",
    methods: ["inspect"],
  },
  {
    name: "createVonageMessageController",
    from: "@absolutejs/dispatch-vonage",
    methods: ["markWhatsAppRead", "revokeRcsMessage"],
  },
  {
    name: "createVonageAdapter",
    methods: ["send"],
    from: "@absolutejs/dispatch-vonage",
    fields: {
      apiKey: "string",
      applicationId: "string",
      idempotencyLeaseMs: "number",
      now: "function",
      resolveTenant: "function",
      ttl: "number",
      webhookUrl: "string",
    },
  },
  {
    name: "createVonageWebhookHandler",
    from: "@absolutejs/dispatch-vonage",
    fields: {
      handler: "function",
      synthetic: "boolean",
      inline: "boolean",
      now: "function",
      replayToleranceMs: "number",
      resolveAccount: "function",
      resolveConsentScopes: "function",
      retentionMs: "number",
    },
  },
  {
    name: "createVonageWebhookProcessor",
    methods: ["process"],
    from: "@absolutejs/dispatch-vonage",
    fields: {
      handler: "function",
      synthetic: "boolean",
      inline: "boolean",
      now: "function",
      replayToleranceMs: "number",
      resolveAccount: "function",
      resolveConsentScopes: "function",
      retentionMs: "number",
    },
  },
];
function inspectDispatchVonage(review, { absent, unknown }) {
  const { call, errors, pending } = review;
  const { get, prod } = review;
  const { name, method } = call;
  function required(key, value, test, hint) {
    if (value === unknown) pending.add(key);
    else if (value === absent || !test(value)) errors.add(key + " " + hint);
  }
  function text(key, v, min = 1) {
    required(
      key,
      v,
      (x) => typeof x === "string" && x.trim().length >= min,
      "needs at least " +
        min +
        " nonblank characters including internal spaces",
    );
  }
  function phone(key, v) {
    required(
      key,
      v,
      (x) => typeof x === "string" && /^\+?[1-9]\d{6,14}$/.test(x),
      "must be 7 to 15 E.164 digits with optional +",
    );
  }
  function endpoint(key) {
    required(
      key,
      get(key),
      (v) => {
        try {
          const u = new URL(v);
          return (
            !u.username &&
            !u.password &&
            (u.protocol === "https:" ||
              (u.protocol === "http:" &&
                ["localhost", "127.0.0.1"].includes(u.hostname)))
          );
        } catch {
          return false;
        }
      },
      "requires credential-free HTTPS or local HTTP",
    );
  }
  const arg = (i, k) => call.argumentLiteral(i, k);
  if (name === "createVonageMessageController") {
    if (method) text("messageId", arg(0));
    else review.methods("messages", "updateMessage");
    return;
  }
  if (name === "createVonageRcsCapabilityManager") {
    if (method) {
      text("agentId", arg(0));
      phone("phoneNumber", arg(1));
    } else review.callback("getDeviceCapabilities");
    return;
  }
  if (name === "createVonageRegistrationManager") {
    if (!method) {
      review.methods("brands", "create", "retrieve");
      review.methods("campaigns", "create", "retrieve");
      review.methods("numbers", "linkToCampaign", "listForCampaign");
    } else if (method === "inspect") {
      review.text("brandId");
      review.text("campaignId");
      if (get("requireLinkedNumber") !== absent)
        required(
          "requireLinkedNumber",
          get("requireLinkedNumber"),
          (x) => typeof x === "boolean",
          "must be boolean",
        );
    } else if (method === "registerBrand") {
      for (const k of [
        "account_id",
        "country",
        "email",
        "entity_type",
        "vertical",
      ])
        review.text(k);
    } else {
      text("brandId", arg(0));
      if (method === "linkNumber") {
        text("campaignId", arg(1));
        text("country", arg(2, "country"));
        phone("number", arg(2, "number"));
      } else {
        for (const k of ["account_id", "usecase"]) text(k, arg(1, k));
        text("description", arg(1, "description"), 40);
        text("sample_one", arg(1, "sample_one"), 20);
        const flow = call.argumentMembers(
          1,
          "message_flow_details",
          "registry",
        );
        if (!flow && arg(1, "message_flow_details") === unknown)
          pending.add("message_flow_details");
        else if (!flow?.length)
          errors.add("Supply nonempty message_flow_details");
      }
    }
    return;
  }
  if (name.includes("Readiness")) {
    review.text("applicationId");
    review.methods("client.applications", "getApplication");
    endpoint("inboundWebhookUrl");
    endpoint("statusWebhookUrl");
    if (name.endsWith("HealthCheck")) {
      review.limit("cacheMs", 0);
      review.callback("now", true);
      review.optionalText("name");
    } else
      for (const key of [
        "carrierRegistrationApproved",
        "consentPolicyInstalled",
        "durableInboxInstalled",
        "optOutWorkflowTested",
        "signedWebhooksEnabled",
      ])
        required(
          key,
          get("assertions." + key),
          (x) => x === true,
          "requires explicit confirmation",
        );
    return;
  }
  if (name === "createVonageAdapter") {
    if (method) {
      errors.add("Use Dispatch messaging to authorize Vonage sends");
      return;
    }
    review.text("apiKey");
    review.methods("client.messages", "send");
    endpoint("webhookUrl");
    if (get("applicationId") !== absent)
      required(
        "applicationId",
        get("applicationId"),
        (x) =>
          typeof x === "string" &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            x,
          ),
        "must be a UUID",
      );
    if (get("ttl") !== absent)
      required(
        "ttl",
        get("ttl"),
        (x) => Number.isInteger(x) && x >= 1 && x <= 259200,
        "must be 1 to 259200 seconds",
      );
    if (get("defaultFrom") !== absent && review.object("defaultFrom"))
      for (const route of [
        "messenger",
        "mms",
        "rcs",
        "sms",
        "viber",
        "whatsapp",
      ])
        review.optionalText("defaultFrom." + route);
    if (get("idempotencyStore") !== absent)
      review.methods(
        "idempotencyStore",
        "begin",
        "markExecuting",
        "markIndeterminate",
        "complete",
      );
  } else {
    if (method === "process") {
      review.text("rawBody");
      required(
        "authorization",
        get("authorization"),
        (x) =>
          typeof x === "string" && /^Bearer [^\s.]+\.[^\s.]+\.[^\s.]+$/.test(x),
        "must carry the Bearer JWT",
      );
      return;
    }
    const drain = name === "drainVonageWebhookInbox";
    review.callback("handler");
    if (drain) review.optionalText("streamId");
    else {
      review.callback("resolveAccount");
      review.limit("replayToleranceMs", 0);
      review.limit("retentionMs", 0);
    }
    if (get("consentLedger") !== absent) {
      review.methods("consentLedger", "revoke");
      review.callback("resolveConsentScopes");
      pending.add("Confirm nonempty consent scopes for the inbox tenant");
    }
    const synthetic = get("synthetic");
    if (synthetic === unknown) pending.add("synthetic");
    else if (synthetic === true) {
      if (prod) errors.add("Keep synthetic Vonage intake outside production");
      if (get("managed") !== absent) errors.add("Choose one inbox mode");
      review.methods(
        "inbox",
        ...(drain ? ["claimPending"] : ["accept", "purgeCompleted"]),
        "markExecuting",
        "quarantine",
        "complete",
      );
    } else if (review.object("managed")) {
      review.callback("managed.admit");
      review.callback("managed.drain");
      if (review.object("managed.scope")) {
        required(
          "managed.scope.provider",
          get("managed.scope.provider"),
          (x) => x === "vonage",
          "must be vonage",
        );
        for (const key of ["tenant", "account", "stream"])
          review.text("managed.scope." + key);
      }
    }
    if (drain) return;
  }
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
    if (["apiKey", "applicationId"].includes(key) && !(value.trim().length > 0))
      errors.add("Use nonblank text for " + key);
    if (
      ["idempotencyLeaseMs"].includes(key) &&
      !(Number.isSafeInteger(value) && value > 0)
    )
      errors.add("Use a positive integer for " + key);
  }

  if (
    review.prod &&
    target.fields.synthetic &&
    call.literal("synthetic") === true
  )
    review.warnings.add(
      "Review synthetic dispatch-vonage wiring in production",
    );
}
export default {
  contract: 1,
  check(context) {
    if (!context.reviewSource)
      return [
        {
          id: "source",
          label: "dispatch-vonage diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspectDispatchVonage);
  },
};
