// Static checks only. Never evaluate caller expressions or report option values.
const targets = [
  {
    name: "createSmsBoostingAdapter",
    from: "@absolutejs/dispatch-smsboosting",
    fields: {
      baseUrl: "string",
      account: "string",
      password: "string",
      fetch: "function",
      defaultSender: "string",
      schedulingTimeZone: "string",
    },
  },
  {
    name: "createSmsBoostingReportHandler",
    from: "@absolutejs/dispatch-smsboosting",
    fields: {
      synthetic: "boolean",
      inline: "boolean",
      account: "string",
      verify: "function",
    },
  },
];
function inspectDispatchSmsboosting(review, { absent, unknown }) {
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
      ["account", "password", "baseUrl"].includes(key) &&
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
      "Review synthetic dispatch-smsboosting wiring in production",
    );
}
export default {
  contract: 1,
  check(context) {
    if (!context.reviewSource)
      return [
        {
          id: "source",
          label: "dispatch-smsboosting diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspectDispatchSmsboosting);
  },
};
