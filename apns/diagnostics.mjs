// Inspect literal APNs wiring without reading a key or contacting Apple.
const from = "@absolutejs/dispatch-apns";
const targets = [
  { from, name: "createApnsAdapter", methods: ["send"] },
  { from, name: "createApnsProviderToken" },
];
function inspectDispatchApns(r, { absent, unknown }) {
  const { call, prod, get, errors, warnings, pending } = r;
  if (call.method === "send") {
    errors.add(
      "Use a Dispatch push operation with a one-use permit instead of sending directly",
    );
    if (!r.object("$self")) return;
    r.text("to");
    r.text("body");
    const priority = get("metadata.priority");
    if (priority === unknown) pending.add("priority");
    else if (priority !== absent && priority !== 5 && priority !== 10)
      errors.add("Choose APNs priority 5 or 10");
    if (
      get("metadata.id") !== absent &&
      call.receiverLiteral("synthetic") === absent
    )
      errors.add("Let Dispatch set the APNs identifier");
    return;
  }
  if (get("$self") === unknown && !r.structured("$self")) {
    pending.add("options");
    return;
  }
  const token = call.name === "createApnsProviderToken";
  for (const key of token
    ? ["keyId", "teamId"]
    : ["bundleId", "keyId", "teamId"]) {
    r.text(key);
    if (typeof get(key) === "string" && !/^[a-zA-Z0-9_.-]+$/.test(get(key)))
      errors.add("Check the identifier syntax for " + key);
  }
  r.text("privateKey");
  if (prod && typeof get("privateKey") === "string")
    warnings.add("Load privateKey from protected configuration");
  if (token) {
    r.required("issuedAt");
    r.limit("issuedAt", 0);
    if (typeof get("issuedAt") === "number" && get("issuedAt") >= 100000000000)
      warnings.add("Use Unix seconds for issuedAt, not milliseconds");
    return;
  }
  const environment = get("environment");
  if (environment === unknown) pending.add("environment");
  else if (
    environment !== absent &&
    !["production", "sandbox"].includes(environment)
  )
    errors.add("Choose production or sandbox for environment");
  else if (prod && environment === "sandbox")
    warnings.add("Check the sandbox environment against the registered route");
  const synthetic = get("synthetic");
  r.callback("clock", true);
  if (synthetic === unknown) pending.add("synthetic");
  else if (synthetic === true) {
    if (prod) errors.add("Remove synthetic APNs fixtures from production");
    if (r.object("transport")) {
      r.callback("transport.send");
      r.callback("transport.close", true);
    }
  } else {
    if (synthetic !== absent)
      errors.add(
        "Omit synthetic on a live adapter or set true with a fixture transport",
      );
    for (const key of ["clock", "transport"])
      if (get(key) !== absent)
        errors.add("Use " + key + " only with synthetic APNs fixtures");
  }
}
export default {
  contract: 1,
  check(context) {
    if (!context.reviewSource)
      return [
        {
          id: "source",
          label: "dispatch-apns diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspectDispatchApns);
  },
};
