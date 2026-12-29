// Static checks only. Never evaluate caller expressions or report option values.
const from = "@absolutejs/dispatch-aws-end-user-messaging";
const targets = [
  {
    from,
    name: "createAwsEndUserMessagingRegistrationManager",
    methods: ["create", "putFields", "inspect", "submit"],
  },
  { from, name: "inspectAwsEndUserMessagingReadiness" },
  { from, name: "drainAwsEndUserMessagingEventInbox" },
  {
    name: "createAwsEndUserMessagingAdapter",
    methods: ["send"],
    from: "@absolutejs/dispatch-aws-end-user-messaging",
    fields: {
      configurationSetName: "string",
      dryRun: "boolean",
      messageFeedbackEnabled: "boolean",
      messageType: ["PROMOTIONAL", "TRANSACTIONAL"],
      notifyConfigurationId: "string",
      originationIdentity: "string",
      protectConfigurationId: "string",
      whatsappMetaApiVersion: "string",
      whatsappPhoneNumberId: "string",
    },
  },
  {
    name: "createAwsEndUserMessagingEventHandler",
    from: "@absolutejs/dispatch-aws-end-user-messaging",
    fields: {
      synthetic: "boolean",
      inline: "boolean",
      streamId: "string",
      verify: "function",
    },
  },
];
function inspectDispatchAwsEndUserMessaging(review, { absent, unknown }) {
  const { call, errors, pending, get, warnings, prod } = review;
  if (call.method === "send") {
    errors.add("Route AWS sends through Dispatch for authorization");
    if (get("extensions.aws") !== absent)
      errors.add("Remove AWS overrides from protected sends");
    return;
  }
  if (call.name === "createAwsEndUserMessagingRegistrationManager") {
    if (!call.method) {
      review.callback("send");
      return;
    }
    if (call.method === "create") {
      review.text("RegistrationType");
      return;
    }
    review.text("$self");
    const arg = call.argumentLiteral(1);
    if (call.method === "submit") {
      if (arg === unknown) pending.add("awsReview");
      else if (arg !== absent && typeof arg !== "boolean")
        errors.add("Use a boolean for awsReview");
    }
    if (call.method === "putFields") {
      const fields = call.argumentMembers(1, "$self", "registry");
      if (!fields) {
        if (arg === unknown) pending.add("registration fields");
        else errors.add("Supply registration fields");
        return;
      }
      if (!fields.length) warnings.add("An empty field map sends no updates");
      for (const field of fields) {
        if (!field.name?.trim()) errors.add("Use nonblank registration paths");
        const keys = ["attachmentId", "text", "choices"].filter(
          (k) => field.literal(k) !== absent,
        );
        if (!field.object("$self") && field.literal("$self") === unknown) {
          pending.add("field");
          continue;
        }
        if (keys.length !== 1) {
          errors.add("Choose one field value type");
          continue;
        }
        const key = keys[0],
          value = field.literal(key);
        if (key === "choices") {
          const choices = field.list(key);
          if (!choices && value === unknown) pending.add("choices");
          else if (
            !choices?.length ||
            choices.some(
              (v) => v !== unknown && (typeof v !== "string" || !v.trim()),
            )
          )
            errors.add("Supply nonblank choices");
          else if (choices.includes(unknown)) pending.add("choices");
        } else if (value === unknown) pending.add(key);
        else if (typeof value !== "string" || !value.trim())
          errors.add("Supply a nonblank " + key);
      }
    }
    return;
  }
  if (call.name === "inspectAwsEndUserMessagingReadiness") {
    review.methods("client", "send");
    for (const key of [
      "originationIdentity",
      "configurationSetName",
      "protectConfigurationId",
    ])
      review.text(key);
    return;
  }
  const drain = call.name === "drainAwsEndUserMessagingEventInbox";
  if (drain || call.name === "createAwsEndUserMessagingEventHandler") {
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
          else if (provider !== "aws-end-user-messaging")
            errors.add("Bind the managed scope to aws-end-user-messaging");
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
    review.methods("client", "send");
    if (
      get("socialClient") !== absent ||
      get("whatsappPhoneNumberId") !== absent ||
      get("whatsappMetaApiVersion") !== absent
    ) {
      review.methods("socialClient", "send");
      review.text("whatsappPhoneNumberId");
      review.optionalText("whatsappMetaApiVersion");
    }
    for (const key of ["notifyConfigurationId", "protectConfigurationId"])
      review.optionalText(key);
    if (get("dryRun") === true) warnings.add("Protected sends reject dryRun");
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
      [
        "originationIdentity",
        "whatsappPhoneNumberId",
        "configurationSetName",
      ].includes(key) &&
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
          label: "dispatch-aws-end-user-messaging diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspectDispatchAwsEndUserMessaging);
  },
};
