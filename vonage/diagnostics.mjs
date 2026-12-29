// Static checks only. Never evaluate caller expressions or report option values.
const targets = [
  {
    name: "createVonageAdapter",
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
