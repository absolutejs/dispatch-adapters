// Static checks only. Never evaluate caller expressions or report option values.
const from = "@absolutejs/dispatch-telnyx";
const targets = [
  {
    from,
    name: "createTelnyxComplianceManager",
    methods: [
      "submitA2P",
      "submitTollFree",
      "inspect",
      "updateRejectedTollFree",
    ],
  },
  {
    from,
    name: "createTelnyxScheduledMessageManager",
    methods: ["inspect", "cancel"],
  },
  { from, name: "checkTelnyxRcsCapabilities" },
  { from, name: "checkTelnyxMessagingReadiness" },
  { from, name: "inspectTelnyxMessagingReadiness" },
  { from: from + "/health", name: "createTelnyxReadinessHealthCheck" },
  { from, name: "drainTelnyxWebhookInbox" },
  {
    name: "createTelnyxAdapter",
    methods: ["send"],
    from: "@absolutejs/dispatch-telnyx",
    fields: {
      accountId: "string",
      allowNativeScheduling: "boolean",
      autoDetectLongMessages: "boolean",
      encoding: ["auto", "gsm7", "ucs2"],
      idempotencyLeaseMs: "number",
      messagingProfileId: "string",
      now: "function",
      rcsAgentId: "string",
      resolveTenant: "function",
      webhookFailoverUrl: "string",
      webhookUrl: "string",
    },
  },
  {
    name: "createTelnyxWebhookHandler",
    from: "@absolutejs/dispatch-telnyx",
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
    name: "createTelnyxWebhookProcessor",
    methods: ["process"],
    from: "@absolutejs/dispatch-telnyx",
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
function inspectDispatchTelnyx(review, { absent, unknown }) {
  const { call, errors, pending, warnings, get, prod } = review;
  const { method, name } = call;
  const https = (key) => {
    const v = get(key);
    if (v === unknown) {
      pending.add(key);
      return;
    }
    try {
      const u = new URL(v);
      if (u.protocol !== "https:" || u.username || u.password) throw Error();
    } catch {
      errors.add("Supply a credential-free HTTPS URL for " + key);
    }
  };
  const profile = () => {
    review.text("messagingProfileId");
    https("webhookUrl");
    review.optionalText("rcsAgentId");
  };
  if (name === "createTelnyxScheduledMessageManager") {
    if (method) review.text("$self");
    else review.methods("messages", "retrieve", "cancelScheduled");
    return;
  }
  if (name === "checkTelnyxRcsCapabilities") {
    review.text("agentId");
    review.text("phoneNumber");
    if (
      typeof get("phoneNumber") === "string" &&
      !/^\+[1-9]\d{1,14}$/.test(get("phoneNumber"))
    )
      errors.add("Use E.164 for phoneNumber");
    review.methods("client.messaging.rcs", "retrieveCapabilities");
    return;
  }
  if (name === "createTelnyxComplianceManager") {
    if (!method) {
      review.methods("messaging10dlc.brand", "create", "retrieve");
      review.methods("messaging10dlc.campaign", "retrieve");
      review.methods("messaging10dlc.campaignBuilder", "submit");
      review.methods(
        "messagingTollfree.verification.requests",
        "create",
        "retrieve",
        "update",
      );
    } else if (method === "inspect") {
      const kind = get("kind");
      if (kind === unknown) pending.add("kind");
      else if (kind === "a2p") {
        review.text("brandId");
        review.text("campaignId");
      } else if (kind === "toll-free") review.text("verificationRequestId");
      else errors.add("Choose a2p or toll-free inspection");
    } else if (method === "updateRejectedTollFree") {
      review.text("$self");
      const arg = call.argumentLiteral(1);
      if (arg !== unknown)
        errors.add("Supply the corrected verification request");
      else if (!call.argumentMembers(1, "$self", "registry"))
        pending.add("update");
    } else {
      for (const prefix of method === "submitA2P"
        ? ["brand.", "campaign."]
        : [""]) {
        https(prefix + "privacyPolicyUrl");
        https(prefix + "termsOfServiceUrl");
      }
      if (method === "submitA2P") review.text("campaign.messageFlow");
      else
        for (const key of [
          "businessRegistrationCountry",
          "businessRegistrationNumber",
          "businessRegistrationType",
          "optInWorkflow",
          "productionMessageContent",
          "useCaseSummary",
        ])
          review.text(key);
    }
    return;
  }
  if (name.includes("Readiness")) {
    profile();
    review.methods("client.messagingProfiles", "retrieve");
    const agent = get("rcsAgentId");
    if (agent !== absent && agent !== unknown)
      review.methods("client.messaging.rcs.agents", "retrieve");
    if (name === "createTelnyxReadinessHealthCheck") {
      review.limit("cacheMs", 0);
      review.callback("now", true);
      review.optionalText("name");
    } else {
      const keys = [
        "carrierRegistrationApproved",
        "consentPolicyInstalled",
        "durableInboxInstalled",
        "optOutWorkflowTested",
      ];
      if (agent !== absent && agent !== unknown) keys.push("rcsAgentApproved");
      for (const key of keys) {
        const v = get("assertions." + key);
        if (v === unknown) pending.add(key);
        else if (v !== true) errors.add("Readiness requires confirmed " + key);
      }
    }
    return;
  }
  if (name === "createTelnyxAdapter") {
    if (method) {
      errors.add("Use Dispatch messaging to authorize a Telnyx send");
      if (get("sendAt") !== absent)
        errors.add("Use host scheduling for protected sends");
      return;
    }
    profile();
    review.text("accountId");
    const id = get("messagingProfileId");
    if (
      typeof id === "string" &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        id,
      )
    )
      errors.add("Use a UUID for messagingProfileId");
    if (get("webhookFailoverUrl") !== absent) https("webhookFailoverUrl");
    review.methods("client.messages", "send");
    if (typeof get("rcsAgentId") === "string")
      review.methods("client.messages.rcs", "send");
    if (get("idempotencyStore") !== absent)
      review.methods(
        "idempotencyStore",
        "begin",
        "markExecuting",
        "markIndeterminate",
        "complete",
      );
    if (prod && get("allowNativeScheduling") === true)
      warnings.add("Dispatch 0.14 protected sends require host scheduling");
  } else {
    if (method === "process") {
      for (const key of ["rawBody", "signature", "timestamp"]) review.text(key);
      if (
        typeof get("timestamp") === "string" &&
        !/^\d+$/.test(get("timestamp"))
      )
        errors.add("Use the provider timestamp header");
      return;
    }
    const drain = name === "drainTelnyxWebhookInbox";
    review.callback("handler");
    if (drain) review.optionalText("streamId");
    else {
      review.callback("resolveAccount");
      review.limit("replayToleranceMs", 0);
      review.limit("retentionMs", 0);
    }
    const synthetic = get("synthetic");
    if (synthetic === unknown) pending.add("synthetic");
    else if (synthetic === true) {
      if (prod) errors.add("Keep synthetic Telnyx inboxes outside production");
      if (get("managed") !== absent) errors.add("Choose one inbox mode");
      if (drain) review.methods("inbox", "claimPending", "complete");
      else review.methods("inbox", "purgeCompleted", "accept", "complete");
    } else {
      if (synthetic !== absent) errors.add("Omit synthetic for managed intake");
      if (review.object("managed")) {
        review.callback("managed.admit");
        review.callback("managed.drain");
        if (review.object("managed.scope")) {
          const provider = get("managed.scope.provider");
          if (provider === unknown) pending.add("provider");
          else if (provider !== "telnyx")
            errors.add("Use a Telnyx managed inbox");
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
    if (
      ["accountId", "messagingProfileId"].includes(key) &&
      !(value.trim().length > 0)
    )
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
          label: "dispatch-telnyx diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspectDispatchTelnyx);
  },
};
