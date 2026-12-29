// Static checks only. Never evaluate caller expressions or report option values.
const targets = [
  {
    name: "createTelnyxAdapter",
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
  const { call, errors, pending } = review;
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

  if (
    review.prod &&
    target.fields.synthetic &&
    call.literal("synthetic") === true
  )
    review.warnings.add(
      "Review synthetic dispatch-telnyx wiring in production",
    );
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
