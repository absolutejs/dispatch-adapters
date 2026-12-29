// Static checks only. Never evaluate caller expressions or report option values.
const from = "@absolutejs/dispatch-sinch";
const targets = [
  {
    from,
    name: "createSinchRegistrationManager",
    methods: [
      "registerBrand",
      "qualifyCampaign",
      "registerCampaign",
      "linkNumber",
      "registerTollFree",
      "inspect",
    ],
  },
  { from, name: "createSinchRegistrationClient" },
  { from, name: "createSinchCapabilityManager", methods: ["lookup"] },
  { from, name: "checkSinchMessagingReadiness" },
  { from, name: "inspectSinchMessagingReadiness" },
  { from: from + "/health", name: "createSinchReadinessHealthCheck" },
  { from, name: "drainSinchWebhookInbox" },
  {
    name: "createSinchAdapter",
    methods: ["send"],
    from: "@absolutejs/dispatch-sinch",
    fields: {
      appId: "string",
      idempotencyLeaseMs: "number",
      now: "function",
      projectId: "string",
      resolveRecipientIdentity: "function",
      resolveTenant: "function",
      ttl: "number",
    },
  },
  {
    name: "createSinchWebhookHandler",
    from: "@absolutejs/dispatch-sinch",
    fields: {
      synthetic: "boolean",
      inline: "boolean",
      now: "function",
      replayToleranceMs: "number",
      resolveAccount: "function",
      retentionMs: "number",
      resolveAccountKey: "function",
    },
  },
  {
    name: "createSinchWebhookIntake",
    methods: ["process"],
    from: "@absolutejs/dispatch-sinch",
    fields: {
      synthetic: "boolean",
      inline: "boolean",
      now: "function",
      replayToleranceMs: "number",
      resolveAccount: "function",
      retentionMs: "number",
    },
  },
];
function inspectDispatchSinch(review, { absent, unknown }) {
  const { call, errors, pending, warnings, get, prod } = review;
  const { method, name } = call;
  const second = (key) => {
    const v = call.argumentLiteral(1);
    if (v === unknown) pending.add(key);
    else if (typeof v !== "string" || !v.trim())
      errors.add("Supply nonblank " + key);
  };
  const https = (key, v = get(key)) => {
    if (v === unknown) {
      pending.add(key);
      return;
    }
    try {
      const u = new URL(v);
      if (u.protocol !== "https:" || u.username || u.password) throw Error();
      if (key.endsWith("Origin") && (u.pathname !== "/" || u.search || u.hash))
        warnings.add("Only the origin is used for " + key);
    } catch {
      errors.add("Supply a credential-free HTTPS URL for " + key);
    }
  };
  const phone = (key) => {
    review.text(key);
    if (typeof get(key) === "string" && !/^\+[1-9]\d{6,14}$/.test(get(key)))
      errors.add("Use an E.164 address for " + key);
  };
  const list = (key, check) => {
    const items = call.members(key, "list");
    if (!items && get(key) === unknown) {
      pending.add(key);
      return;
    }
    if (!items?.length) {
      errors.add("Supply a nonempty list for " + key);
      return;
    }
    for (const item of items) {
      const v = item.literal("$self");
      if (v === unknown) pending.add(key);
      else check(v);
    }
  };
  const transports = (key) =>
    list(key, (v) => {
      if (
        ![
          "instagram",
          "kakao",
          "line",
          "messenger",
          "mms",
          "rcs",
          "sms",
          "telegram",
          "viber",
          "wechat",
          "whatsapp",
        ].includes(v)
      )
        errors.add("Check the Sinch transports in " + key);
    });
  if (name === "createSinchRegistrationManager") {
    if (!method) {
      second("projectId");
      review.methods("brands", "submit", "inspect");
      review.methods("campaigns", "qualify", "submit", "inspect");
      review.methods("numbers", "link", "list");
      review.methods("tollFreeVerifications", "inspect", "submit");
    } else if (method === "linkNumber") {
      review.text("campaignId");
      phone("number");
    } else if (method === "qualifyCampaign") {
      review.text("$self");
      second("useCase");
    } else if (method === "registerCampaign") {
      for (const [key, min] of Object.entries({
        brandId: 1,
        campaignName: 1,
        useCase: 1,
        description: 40,
        sample1: 20,
        sample2: 1,
        sample3: 1,
        stopMessage: 20,
        optInMessage: 20,
        helpMessage: 20,
        messageFlow: 40,
        optinKeywords: 1,
        optoutKeywords: 1,
        helpKeywords: 1,
      })) {
        review.text(key);
        if (typeof get(key) === "string" && get(key).trim().length < min)
          errors.add("Use at least " + min + " characters for " + key);
      }
    } else if (method === "registerBrand") {
      for (const key of [
        "displayName",
        "companyDetails.companyName",
        "companyDetails.brandName",
        "companyDetails.country",
        "financialDetails.taxIdCorporate",
      ])
        review.text(key);
      phone("contactDetails.phoneNumber");
      https("companyDetails.webAddress");
    } else if (method === "registerTollFree") {
      for (const key of [
        "businessContactEmail",
        "businessName",
        "businessRegistrationNumber",
        "messageVolume",
        "optInWorkflowDescription",
        "productionMessageContent",
        "useCase",
        "useCaseSummary",
      ])
        review.text(key);
      phone("phoneNumber");
      phone("businessContactPhone");
      https("corporateWebsite");
      list("optInWorkflowImageUrls", (v) => https("optInWorkflowImageUrls", v));
    } else {
      for (const key of [
        "projectId",
        "brandRegistrationId",
        "campaignRegistrationId",
        "campaignId",
      ])
        review.text(key);
      review.optionalText("tollFreeRegistrationId");
    }
    return;
  }
  if (name === "createSinchRegistrationClient") {
    review.text("keyId");
    review.text("keySecret");
    review.callback("fetch", true);
    review.callback("now", true);
    if (prod && typeof get("keySecret") === "string")
      warnings.add("Read keySecret from protected configuration");
    for (const key of ["authOrigin", "registrationOrigin", "numbersOrigin"])
      if (get(key) !== absent) https(key);
    return;
  }
  if (name === "createSinchCapabilityManager") {
    if (method) {
      review.text("address");
      transports("transports");
    } else {
      second("appId");
      review.methods("conversation.capability", "lookup");
    }
    return;
  }
  if (name.includes("Readiness")) {
    review.text("appId");
    https("webhookUrl");
    transports("requiredTransports");
    review.methods("client.conversation.app", "get");
    review.methods("client.conversation.webhooks", "list");
    if (name === "createSinchReadinessHealthCheck") {
      review.limit("cacheMs", 0);
      review.callback("now", true);
      review.optionalText("name");
    } else {
      for (const key of [
        "carrierRegistrationApproved",
        "consentPolicyInstalled",
        "durableInboxInstalled",
        "optOutWorkflowTested",
        "retentionPolicyReviewed",
      ]) {
        const v = get("assertions." + key);
        if (v === unknown) pending.add(key);
        else if (v !== true) errors.add("Readiness requires confirmed " + key);
      }
    }
    return;
  }
  if (name === "createSinchAdapter") {
    if (method) {
      errors.add("Use Dispatch messaging to authorize a Sinch send");
      if (get("sendAt") !== absent)
        errors.add("Schedule outside the Sinch adapter");
      return;
    }
    review.text("projectId");
    review.text("appId");
    review.methods("client.conversation.messages", "send");
    review.limit("ttl", 3);
    review.limit("idempotencyLeaseMs");
    if (get("idempotencyStore") !== absent)
      review.methods(
        "idempotencyStore",
        "begin",
        "markExecuting",
        "markIndeterminate",
        "complete",
      );
    if (get("defaultFrom") !== absent && review.object("defaultFrom")) {
      for (const item of call.members("defaultFrom", "registry") ?? []) {
        if (!["sms", "mms"].includes(item.name))
          errors.add("Only SMS and MMS support explicit Sinch senders");
        const v = item.literal("$self");
        if (v === unknown) pending.add("defaultFrom");
        else if (typeof v !== "string" || !v.trim())
          errors.add("Supply nonblank sender values");
      }
    }
  } else {
    if (method === "process") {
      for (const key of [
        "accountKey",
        "rawBody",
        "headers.nonce",
        "headers.signature",
        "headers.timestamp",
      ])
        review.text(key);
      if (get("headers.algorithm") === unknown) pending.add("algorithm");
      else if (get("headers.algorithm") !== "HmacSHA256")
        errors.add("Check the Sinch webhook algorithm");
      return;
    }
    const drain = name === "drainSinchWebhookInbox";
    if (drain) {
      review.callback("handler");
      review.limit("limit");
      review.optionalText("streamId");
    } else {
      review.callback("resolveAccount");
      if (name === "createSinchWebhookHandler")
        review.callback("resolveAccountKey");
      review.limit("replayToleranceMs", 0);
      review.limit("retentionMs", 0);
      if (get("inline") === true || get("effects") !== absent)
        review.methods("effects", "handler");
    }
    const synthetic = get("synthetic");
    if (synthetic === unknown) pending.add("synthetic");
    else if (synthetic === true) {
      if (prod) errors.add("Keep synthetic Sinch intake outside production");
      if (get("managed") !== absent) errors.add("Choose one inbox mode");
      if (drain) review.methods("inbox", "claimPending", "complete");
      else review.methods("inbox", "purgeCompleted", "enqueue");
    } else {
      if (synthetic !== absent) errors.add("Omit synthetic for managed intake");
      if (drain) review.range("limit", 500);
      if (review.object("managed")) {
        review.callback("managed.admit");
        review.callback("managed.drain");
        if (review.object("managed.scope")) {
          const provider = get("managed.scope.provider");
          if (provider === unknown) pending.add("provider");
          else if (provider !== "sinch")
            errors.add("Use a Sinch managed inbox");
          for (const key of [
            "managed.scope.tenant",
            "managed.scope.account",
            "managed.scope.stream",
          ]) {
            review.text(key);
            if (get(key)?.length > 1024) errors.add("Shorten " + key);
          }
        }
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
    if (["appId", "projectId"].includes(key) && !(value.trim().length > 0))
      errors.add("Use nonblank text for " + key);
    if (
      ["idempotencyLeaseMs"].includes(key) &&
      !(Number.isSafeInteger(value) && value > 0)
    )
      errors.add("Use a positive integer for " + key);
  }
}
export default {
  contract: 1,
  check(context) {
    if (!context.reviewSource)
      return [
        {
          id: "source",
          label: "dispatch-sinch diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspectDispatchSinch);
  },
};
