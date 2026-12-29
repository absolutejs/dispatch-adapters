// Review literal wiring without fetching credentials or contacting Firebase.
const from = "@absolutejs/dispatch-fcm";
const targets = [
  { from, name: "createFcmAdapter", methods: ["send"] },
  { from, name: "validateFcmMessage" },
];
function inspectDispatchFcm(r, { absent, unknown }) {
  const { call, get, errors, pending, warnings, prod } = r;
  if (call.method === "send")
    errors.add("Use a protected Dispatch push operation");
  if (call.name === "validateFcmMessage" || call.method === "send") {
    r.text("to");
    const type = get("metadata.targetType"),
      to = get("to");
    if (type === unknown) pending.add("targetType");
    else if (type !== absent && !["condition", "token", "topic"].includes(type))
      errors.add("Choose token, topic or condition for targetType");
    else {
      if (typeof to === "string" && to.startsWith("/topics/")) {
        if (type === absent || type === "token")
          errors.add("Declare topic targets explicitly for offline validation");
        if (type === "topic" && !to.slice(8).trim())
          errors.add("Supply a nonblank topic after the prefix");
      }
      if (prod && (type === "topic" || type === "condition"))
        warnings.add("Dispatch 0.14 live pushes require an explicit device");
    }
    for (const key of [
      "metadata.validateOnly",
      "data.absolutePushReceipt",
      "metadata.android.data",
      "metadata.webpush.data",
      "metadata.apns.payload.absolutePushReceipt",
    ]) {
      const value = get(key);
      if (value === unknown && !r.structured(key)) pending.add(key);
      else if (value !== absent) errors.add("Remove reserved field " + key);
    }
    for (const key of ["body", "title", "to"]) {
      const value = get(key);
      if (
        typeof value === "string" &&
        new TextEncoder().encode(value).length > 65536
      )
        errors.add("Reduce encoded message size");
    }
    return;
  }
  r.text("projectId");
  const project = get("projectId");
  if (typeof project === "string" && !/^[a-zA-Z0-9_-]+$/.test(project))
    errors.add("Check projectId syntax");
  const synthetic = get("synthetic");
  if (synthetic === unknown) pending.add("synthetic");
  else if (synthetic === true) {
    if (prod) errors.add("Keep synthetic FCM transports outside production");
    r.callback("fetch");
    r.methods("auth", "getClient");
  } else {
    if (synthetic !== absent) errors.add("Omit synthetic for native delivery");
    for (const key of ["origin", "fetch"])
      if (get(key) !== absent)
        errors.add("Only synthetic adapters accept " + key);
    if (get("auth") !== absent) r.methods("auth", "getClient");
  }
  r.optionalText("origin");
  if (get("origin") !== absent) r.endpoint("origin");
  if (get("credentials") !== absent) {
    r.object("credentials");
    if (r.structured("auth") && r.structured("credentials"))
      warnings.add("Explicit auth overrides credentials");
    if (typeof get("credentials.private_key") === "string")
      warnings.add("Keep private credentials outside source code");
  }
}
export default {
  contract: 1,
  check(context) {
    if (!context.reviewSource)
      return [
        {
          id: "source",
          label: "dispatch-fcm diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspectDispatchFcm);
  },
};
