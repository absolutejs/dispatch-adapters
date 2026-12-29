// Static checks only. Never evaluate caller expressions or report option values.
const targets = [
  {
    name: "createPostgresTwilioIdempotencyStore",
    from: "@absolutejs/dispatch-twilio",
  },
  {
    name: "createMemoryTwilioIdempotencyStore",
    from: "@absolutejs/dispatch-twilio",
  },
  {
    name: "createPostgresTwilioEventStreamStore",
    from: "@absolutejs/dispatch-twilio",
    methods: ["claimPending"],
  },
  {
    name: "createMemoryTwilioEventStreamStore",
    from: "@absolutejs/dispatch-twilio",
    methods: ["claimPending"],
  },
  {
    name: "createPostgresTwilioLifecycleStore",
    from: "@absolutejs/dispatch-twilio",
    methods: ["claimPending"],
  },
  {
    name: "createMemoryTwilioLifecycleStore",
    from: "@absolutejs/dispatch-twilio",
    methods: ["claimPending"],
  },
  {
    name: "createTwilioHealthChecks",
    from: "@absolutejs/dispatch-twilio/health",
  },
  {
    name: "classifyTwilioStatusTransition",
    from: "@absolutejs/dispatch-twilio",
  },
  { name: "parseTwilioWebhookEvent", from: "@absolutejs/dispatch-twilio" },
  { name: "importTwilioPending", from: "@absolutejs/dispatch-twilio" },
  {
    name: "inspectTwilioMessagingReadiness",
    from: "@absolutejs/dispatch-twilio",
  },
  {
    name: "checkTwilioMessagingReadiness",
    from: "@absolutejs/dispatch-twilio",
  },
  {
    name: "createTwilioComplianceManager",
    from: "@absolutejs/dispatch-twilio",
    methods: [
      "inspect",
      "registerA2PBrand",
      "registerA2PCampaign",
      "initializeTollFreeEmbeddableInquiry",
      "submitTollFreeVerification",
    ],
  },
  {
    name: "createTwilioScheduledMessageManager",
    from: "@absolutejs/dispatch-twilio",
    methods: ["cancel", "inspect"],
  },
  { name: "drainTwilioEventStreamInbox", from: "@absolutejs/dispatch-twilio" },
  { name: "drainTwilioWebhookInbox", from: "@absolutejs/dispatch-twilio" },
  {
    name: "createTwilioAdapter",
    methods: ["send"],
    from: "@absolutejs/dispatch-twilio",
    fields: {
      allowNativeScheduling: "boolean",
      accountSid: "string",
      messagingServiceSid: "string",
      resolveTenant: "function",
      statusCallbackUrl: "string",
      smartEncoded: "boolean",
      validityPeriod: "number",
      now: "function",
    },
  },
  {
    name: "createTwilioEventStreamHandler",
    from: "@absolutejs/dispatch-twilio",
    fields: {
      resolveAuthTokens: "function",
      onEvent: "function",
      publicUrl: "string",
      synthetic: "boolean",
      inline: "boolean",
      maxBodyBytes: "number",
    },
  },
  {
    name: "createTwilioEventStreamProcessor",
    from: "@absolutejs/dispatch-twilio",
    fields: {
      resolveAuthTokens: "function",
      onEvent: "function",
      publicUrl: "string",
      synthetic: "boolean",
      inline: "boolean",
      maxBodyBytes: "number",
    },
  },
  {
    name: "createTwilioWebhookHandler",
    from: "@absolutejs/dispatch-twilio",
    fields: {
      resolveAccount: "function",
      publicUrl: "string",
      synthetic: "boolean",
      inline: "boolean",
      onEvent: "function",
      maxBodyBytes: "number",
    },
  },
  {
    name: "createTwilioWebhookProcessor",
    from: "@absolutejs/dispatch-twilio",
    fields: {
      resolveAccount: "function",
      publicUrl: "string",
      synthetic: "boolean",
      inline: "boolean",
      onEvent: "function",
      maxBodyBytes: "number",
    },
  },
  {
    name: "createVerifiedTwilioAdapter",
    from: "@absolutejs/dispatch-twilio",
    fields: { account: "string", credential: "function", serviceSid: "string" },
  },
];
function inspectDispatchTwilio(review, { absent, unknown }) {
  const { call, errors, pending } = review;
  const { get, prod, warnings } = review;
  const { name, method } = call;
  function requireValue(key, v, test, hint) {
    if (v === unknown) pending.add(key);
    else if (v === absent || !test(v)) errors.add(key + " " + hint);
  }
  const sid = (key, prefix, v = get(key)) =>
    requireValue(
      key,
      v,
      (x) =>
        typeof x === "string" &&
        new RegExp("^(" + prefix + ")[0-9a-fA-F]{32}$").test(x),
      "must be a " + prefix + " SID",
    );
  function url(key, v = get(key), local = false) {
    requireValue(
      key,
      v,
      (x) => {
        try {
          const u = new URL(x);
          return (
            !u.username &&
            !u.password &&
            (u.protocol === "https:" ||
              (local &&
                u.protocol === "http:" &&
                ["localhost", "127.0.0.1"].includes(u.hostname)))
          );
        } catch {
          return false;
        }
      },
      "requires a credential-free HTTPS endpoint" +
        (local ? " or local HTTP" : ""),
    );
  }
  function range(key, min, max, v = get(key)) {
    if (v !== absent)
      requireValue(
        key,
        v,
        (x) => Number.isSafeInteger(x) && x >= min && x <= max,
        "must be an integer from " + min + " to " + max,
      );
  }
  const confirm = (key) =>
    requireValue(key, get(key), (v) => v === true, "requires confirmation");
  const statuses = [
    "accepted",
    "scheduled",
    "queued",
    "sending",
    "sent",
    "delivered",
    "undelivered",
    "failed",
    "canceled",
    "read",
  ];
  if (name === "createTwilioScheduledMessageManager") {
    if (method) sid("messageSid", "SM|MM", call.argumentLiteral(0));
    else review.callback("messages");
    return;
  }
  if (name.endsWith("Store")) {
    if (method === "claimPending") {
      range("limit", 1, 1000, call.argumentLiteral(0));
      return;
    }
    if (name.includes("Postgres")) {
      review.callback("query");
      review.callback("connect");
      for (const k of name.includes("Idempotency")
        ? ["claimTtlMs"]
        : ["claimTtlMs", "retentionMs"])
        range(k, 1000, Number.MAX_SAFE_INTEGER, call.argumentLiteral(1, k));
    } else {
      if (prod)
        warnings.add("Memory storage loses Twilio state across restarts");
      if (!name.includes("Idempotency")) {
        review.limit("claimTtlMs", 1000);
        review.limit("retentionMs", 1000);
        review.callback("now", true);
        if (name.includes("EventStream")) review.callback("redact", true);
        else
          for (const k of ["retainAddresses", "retainContent"])
            if (get(k) !== absent)
              requireValue(
                k,
                get(k),
                (v) => typeof v === "boolean",
                "must be boolean",
              );
      }
    }
    return;
  }
  if (name === "createTwilioHealthChecks") {
    review.limit("windowMs");
    review.limit("failAfter");
    review.limit("graceMs", 0);
    review.callback("now", true);
    review.optionalText("group");
    if (get("exclude") !== absent) {
      const items = call.members("exclude", "list");
      if (items)
        for (const item of items)
          requireValue(
            "exclude",
            item.literal("$self"),
            (x) =>
              ["twilio_store", "twilio_handlers", "twilio_operations"].includes(
                x,
              ),
            "contains an unknown Twilio health check",
          );
      else if (get("exclude") === unknown) pending.add("exclude");
      else errors.add("Use a list for exclude");
    }
    return;
  }
  if (name === "classifyTwilioStatusTransition") {
    const prev = call.argumentLiteral(0);
    if (prev !== undefined && prev !== absent)
      requireValue(
        "previous",
        prev,
        (x) => statuses.includes(x),
        "must be a Twilio status",
      );
    requireValue(
      "next",
      call.argumentLiteral(1),
      (x) => statuses.includes(x),
      "must be a Twilio status",
    );
    return;
  }
  if (name === "parseTwilioWebhookEvent") {
    sid("AccountSid", "AC");
    sid("MessageSid", "SM|MM");
    if (get("OptOutType") !== absent)
      requireValue(
        "OptOutType",
        get("OptOutType"),
        (x) =>
          typeof x === "string" &&
          ["START", "HELP", "STOP"].includes(x.toUpperCase()),
        "must be START, HELP or STOP",
      );
    else if (get("MessageStatus") !== absent || get("SmsStatus") !== absent) {
      const key =
        get("MessageStatus") !== absent ? "MessageStatus" : "SmsStatus";
      requireValue(
        key,
        get(key),
        (x) => statuses.includes(x),
        "must be a Twilio status",
      );
    } else {
      review.text("From");
      review.text("To");
      const count = get("NumMedia");
      if (count !== absent) {
        requireValue(
          "NumMedia",
          count,
          (x) =>
            typeof x === "string" &&
            Number.isInteger(+x) &&
            +x >= 0 &&
            +x <= 10,
          "must describe zero to ten attachments",
        );
        if (typeof count === "string" && +count <= 10)
          for (let i = 0; i < +count; i++) review.text("MediaUrl" + i);
      }
    }
    return;
  }
  if (name.includes("Readiness")) {
    for (const key of [
      ...(name.startsWith("check") ? ["carrierRegistrationApproved"] : []),
      "consentEvidenceStored",
      "optOutConfigured",
      "privacyPolicyPublished",
      "termsPublished",
    ])
      confirm("assertions." + key);
    if (call.factory("store")?.name === "createMemoryTwilioLifecycleStore")
      errors.add("Readiness needs durable lifecycle storage");
    else
      requireValue(
        "store.durability",
        get("store.durability"),
        (x) => x === "durable",
        "must be durable",
      );
    if (name.startsWith("inspect")) {
      review.methods("client.messaging.v1", "services");
      sid("expectedAccountSid", "AC");
      sid("messagingServiceSid", "MG");
      url("inboundWebhookUrl");
      url("statusCallbackUrl");
      if (get("requiresRcsSender") === true) {
        confirm("rcsAssertions.senderApproved");
        confirm("rcsAssertions.advancedOptOutMitigationTested");
      }
      if (get("requiresRcsSender") === unknown)
        pending.add("requiresRcsSender");
    }
    return;
  }
  if (name === "createTwilioComplianceManager") {
    if (!method) {
      review.object("messaging.v1");
      review.object("trusthub.v1");
    } else if (method === "registerA2PBrand") {
      sid("customerProfileBundleSid", "BU");
      sid("a2PProfileBundleSid", "BU");
    } else if (method === "registerA2PCampaign") {
      sid("messagingServiceSid", "MG", call.argumentLiteral(0));
      const arg = (k) => call.argumentLiteral(1, k);
      sid("brandRegistrationSid", "BN", arg("brandRegistrationSid"));
      for (const k of ["description", "messageFlow"])
        requireValue(
          k,
          arg(k),
          (v) =>
            typeof v === "string" &&
            v.length >= 40 &&
            v.length <= (k === "description" ? 4096 : 2048),
          "has invalid campaign length",
        );
      for (const k of ["privacyPolicyUrl", "termsAndConditionsUrl"])
        url(k, arg(k));
      const samples = call.argumentMembers(1, "messageSamples", "list");
      if (!samples && arg("messageSamples") === unknown)
        pending.add("messageSamples");
      else if (!samples || samples.length < 2 || samples.length > 5)
        errors.add("Supply two to five messageSamples");
      else
        for (const sample of samples)
          requireValue(
            "messageSamples",
            sample.literal("$self"),
            (v) => typeof v === "string" && v.length >= 20 && v.length <= 1024,
            "must each contain 20 to 1024 characters",
          );
    } else {
      sid("customerProfileSid", "BU");
      if (method === "inspect") {
        const kind = get("kind");
        if (kind === "a2p") {
          sid("brandRegistrationSid", "BN");
          sid("campaignSid", "[A-Z]{2}");
          sid("messagingServiceSid", "MG");
        } else if (kind === "toll-free")
          sid("tollfreeVerificationSid", "[A-Z]{2}");
        else if (kind === unknown) pending.add("kind");
        else errors.add("Choose a2p or toll-free inspection");
      } else {
        const inquiry = method === "initializeTollFreeEmbeddableInquiry";
        if (inquiry) {
          requireValue(
            "tollfreePhoneNumber",
            get("tollfreePhoneNumber"),
            (v) =>
              typeof v === "string" &&
              /^\+1(?:800|833|844|855|866|877|888)\d{7}$/.test(v),
            "must be NANP toll-free E.164",
          );
          requireValue(
            "notificationEmail",
            get("notificationEmail"),
            (v) =>
              typeof v === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
            "requires an email address",
          );
        } else {
          sid("tollfreePhoneNumberSid", "PN");
          const images = call.members("optInImageUrls", "list");
          if (images)
            for (const image of images)
              url("optInImageUrls", image.literal("$self"));
          else if (get("optInImageUrls") === unknown)
            pending.add("optInImageUrls");
          else errors.add("Supply optInImageUrls");
        }
        for (const k of [
          "businessWebsite",
          "privacyPolicyUrl",
          "termsAndConditionsUrl",
        ])
          if (!inquiry || get(k) !== absent) url(k);
        const business = get("businessType");
        if (business === unknown) pending.add("businessType");
        else if (
          business !== "SOLE_PROPRIETOR" &&
          (!inquiry || business !== absent)
        )
          for (const k of [
            "businessRegistrationNumber",
            "businessRegistrationCountry",
            "businessRegistrationAuthority",
          ])
            review.text(k);
      }
    }
    return;
  }
  if (name === "createTwilioAdapter") {
    if (method) {
      errors.add("Use Dispatch messaging to authorize Twilio sends");
      return;
    }
    sid("accountSid", "AC");
    sid("messagingServiceSid", "MG");
    url("statusCallbackUrl", get("statusCallbackUrl"), true);
    range("validityPeriod", 1, 36000);
    review.methods("client.messages", "create");
    if (get("idempotencyStore") !== absent)
      review.methods(
        "idempotencyStore",
        "begin",
        "complete",
        "markExecuting",
        "markIndeterminate",
        "releasePrepared",
      );
    if (get("allowNativeScheduling") === true)
      warnings.add("Use host scheduling for Dispatch protected sends");
  } else if (name === "createVerifiedTwilioAdapter") {
    sid("account", "AC");
    sid("serviceSid", "MG");
    review.callback("credential");
    review.methods("capture", "load", "save");
  } else {
    const migrate = name === "importTwilioPending",
      drain = name.startsWith("drain"),
      stream = name.includes("EventStream");
    if (migrate) {
      review.methods("client", "query");
      review.callback("verifyPending");
      review.callback("audit");
      confirm("review.stoppedWriters");
      for (const k of ["actor", "reason", "evidence"])
        review.text("review." + k);
      range("limit", 1, 500);
    } else {
      review.callback("onEvent");
      if (!drain) {
        url("publicUrl");
        review.callback(stream ? "resolveAuthTokens" : "resolveAccount");
      }
      if (drain) range("limit", 1, get("synthetic") === true ? 1000 : 500);
    }
    const synthetic = get("synthetic");
    if (!migrate && synthetic === unknown) pending.add("synthetic");
    else if (!migrate && synthetic === true) {
      if (get("managed") !== absent) errors.add("Choose one inbox mode");
      if (drain) review.methods("store", "claimPending", "complete", "release");
      else review.methods("store", "begin", "complete", "release");
      if (drain && prod) warnings.add("Use managed intake in production");
    } else if (review.object("managed")) {
      review.callback("managed.admit");
      review.callback("managed.drain");
      for (const k of ["tenant", "account", "stream"])
        review.text("managed.scope." + k);
      const providers = migrate
        ? ["twilio", "twilio-events"]
        : [stream ? "twilio-events" : "twilio"];
      requireValue(
        "managed.scope.provider",
        get("managed.scope.provider"),
        (v) => providers.includes(v),
        "must match " + providers.join(" or "),
      );
    }
    if (drain || migrate) return;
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
      ["accountSid", "messagingServiceSid"].includes(key) &&
      !(value.trim().length > 0)
    )
      errors.add("Use nonblank text for " + key);
    if (
      ["maxBodyBytes"].includes(key) &&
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
      "Review synthetic dispatch-twilio wiring in production",
    );
}
export default {
  contract: 1,
  check(context) {
    if (!context.reviewSource)
      return [
        {
          id: "source",
          label: "dispatch-twilio diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspectDispatchTwilio);
  },
};
