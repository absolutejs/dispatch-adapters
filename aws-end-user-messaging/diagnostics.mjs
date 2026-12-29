// Static checks only. Never evaluate caller expressions or report option values.
const targets = [
  {
    name: "createAwsEndUserMessagingAdapter",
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
      [
        "originationIdentity",
        "whatsappPhoneNumberId",
        "configurationSetName",
      ].includes(key) &&
      !(value.trim().length > 0)
    )
      errors.add("Use nonblank text for " + key);
  }

  if (
    review.prod &&
    target.fields.synthetic &&
    call.literal("synthetic") === true
  )
    review.warnings.add(
      "Review synthetic dispatch-aws-end-user-messaging wiring in production",
    );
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
