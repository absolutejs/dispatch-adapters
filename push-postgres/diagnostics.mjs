// Static checks only. Never evaluate caller expressions or report option values.
const targets = [
  {
    name: "inventoryLegacyDispatch",
    from: "@absolutejs/dispatch-push-postgres",
  },
];
function inspectDispatchPushPostgres(review, { absent, unknown }) {
  const { call } = review;
  const arg = (i, key) =>
    call.argumentLiteral ? call.argumentLiteral(i, key) : unknown;
  function check(value, label, predicate) {
    if (value === unknown) review.pending.add(label);
    else if (!predicate(value)) review.errors.add("Supply " + label);
  }
  function integer(value, key, min = 1) {
    check(
      value,
      key + " as an integer of at least " + min,
      (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= min,
    );
  }
  function postgresPush({ arg, integer }) {
    if (arg(2) !== absent) integer(arg(2), "a legacy inventory limit");
  }
  postgresPush({ ...review, arg, check, integer });
}

export default {
  contract: 1,
  check(context) {
    if (!context.reviewSource)
      return [
        {
          id: "source",
          label: "dispatch-push-postgres diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspectDispatchPushPostgres);
  },
};
