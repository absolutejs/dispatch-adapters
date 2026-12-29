// Static checks only. Never evaluate caller expressions or report option values.
const from = "@absolutejs/dispatch-infobip";
const targets = [
  { from, name: "drainInfobipWebhookInbox" },
  {
    from,
    name: "createInfobipOperationsClient",
    methods: [
      "createBrand",
      "inspectBrand",
      "createCampaign",
      "inspectCampaign",
      "registerCampaign",
      "requestNumber",
    ],
  },
  {
    name: "createInfobipAdapter",
    methods: ["send"],
    from: "@absolutejs/dispatch-infobip",
    fields: {
      adaptationMode: "boolean",
      apiKey: "string",
      baseUrl: "string",
      deliveryWebhookUrl: "string",
      fetch: "function",
      seenWebhookUrl: "string",
      validateBeforeSend: "boolean",
    },
  },
  {
    name: "createInfobipWebhookHandler",
    from: "@absolutejs/dispatch-infobip",
    fields: {
      synthetic: "boolean",
      inline: "boolean",
      streamId: "string",
      verify: "function",
    },
  },
];
function inspectDispatchInfobip(review, { absent, unknown }) {
  const { call, errors, pending, warnings, prod, get } = review;
  if (call.method) {
    if (call.method === "send") {
      errors.add("Route Infobip messages through protected Dispatch messaging");
      if (get("extensions.infobip") !== absent)
        errors.add("Remove provider-specific overrides from protected sends");
    } else if (
      ["createBrand", "createCampaign", "requestNumber"].includes(call.method)
    ) {
      if (
        review.object("$self") &&
        call.members("$self", "registry")?.length === 0
      )
        warnings.add("Supply the registration request fields");
    } else {
      review.text("$self");
      if ([".", ".."].includes(get("$self")))
        errors.add("Choose a resource identifier instead of a path segment");
    }
    return;
  }
  const drain = call.name === "drainInfobipWebhookInbox";
  if (drain || call.name === "createInfobipWebhookHandler") {
    if (!drain) review.callback("verify");
    review.callback("onEvent", !drain && get("inline") !== true);
    review.optionalText("streamId");
    if (drain) review.limit("limit");
    const synthetic = get("synthetic");
    if (synthetic === unknown) pending.add("synthetic");
    else if (synthetic === true) {
      if (prod) errors.add("Keep synthetic inboxes outside production");
      if (get("managed") !== absent) errors.add("Choose a single inbox mode");
      if (drain) review.methods("inbox", "claimPending", "complete");
      else review.methods("inbox", "enqueue");
      if (get("inline") === true)
        warnings.add("Synthetic events require a separate drain");
    } else {
      if (!drain) {
        const result = call.argumentField(0, "verify")?.returned;
        if (result === true)
          errors.add(
            "Managed verify must return the authenticated account instead of true",
          );
        if (typeof result === "string")
          warnings.add("Verify the request before returning an account");
      }
      if (synthetic !== absent) errors.add("Omit synthetic for managed intake");
      if (drain) review.range("limit", 500);
      if (review.object("managed")) {
        review.callback("managed.admit");
        review.callback("managed.drain");
        if (review.object("managed.scope")) {
          const provider = get("managed.scope.provider");
          if (provider === unknown) pending.add("provider");
          else if (provider !== "infobip")
            errors.add("Bind the managed scope to infobip");
          for (const key of [
            "managed.scope.account",
            "managed.scope.tenant",
            "managed.scope.stream",
          ]) {
            review.text(key);
            if (get(key)?.length > 1024) errors.add("Shorten " + key);
          }
        }
      }
      if (get("streamId") !== absent || get("inbox") !== absent)
        warnings.add("Managed intake uses the bound inbox and stream");
    }
    if (drain) return;
  } else {
    review.text("apiKey");
    if (prod && typeof get("apiKey") === "string")
      warnings.add("Load apiKey from protected configuration");
    review.text("baseUrl");
    const base = get("baseUrl");
    if (typeof base === "string") {
      try {
        const u = new URL(base.includes("://") ? base : "https://" + base);
        if (
          !["http:", "https:"].includes(u.protocol) ||
          u.username ||
          u.password
        )
          throw Error();
        if (u.protocol !== "https:")
          warnings.add("Use HTTPS to protect the API key");
        if (u.pathname !== "/" || u.search || u.hash)
          warnings.add("Only the origin of baseUrl is used");
      } catch {
        errors.add("Supply a credential-free Infobip host or HTTPS baseUrl");
      }
    }
    review.callback("fetch", true);
    if (call.name === "createInfobipOperationsClient") return;
    for (const key of ["deliveryWebhookUrl", "seenWebhookUrl"])
      review.endpoint(key);
    for (const key of ["channelNames", "defaultSenders"]) {
      if (get(key) === absent || !review.object(key)) continue;
      const fields = call.members(key, "registry");
      if (!fields) {
        pending.add(key);
        continue;
      }
      if (key === "channelNames" && fields.length)
        warnings.add(
          "Protected sends reject channel overrides for the selected route",
        );
      for (const item of fields) {
        const v = item.literal("$self");
        if (v === unknown) pending.add(key);
        else if (typeof v !== "string" || !v.trim())
          errors.add("Supply nonblank values in " + key);
      }
    }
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
      ["apiKey", "baseUrl", "deliveryWebhookUrl"].includes(key) &&
      !(value.trim().length > 0)
    )
      errors.add("Use nonblank text for " + key);
  }
}
export default {
  contract: 1,
  check(context) {
    if (!context.reviewSource)
      return [
        {
          id: "source",
          label: "dispatch-infobip diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspectDispatchInfobip);
  },
};
