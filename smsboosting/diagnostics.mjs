// Inspect literal gateway and callback wiring without running any client.
const from = "@absolutejs/dispatch-smsboosting";
const targets = [
  {
    from,
    name: "createSmsBoostingAdapter",
    methods: ["send", "isFailoverEligible"],
  },
  {
    from,
    name: "createSmsBoostingClient",
    methods: [
      "send",
      "sendBatch",
      "getBalance",
      "getReports",
      "receive",
      "createJob",
    ],
  },
  { from, name: "createSmsBoostingReportHandler" },
  { from, name: "drainSmsBoostingReports" },
];
function inspectDispatchSmsboosting(r, { absent, unknown }) {
  const { get, call, errors, pending, warnings, prod } = r;
  const { method, name } = call;
  const adapter = name === "createSmsBoostingAdapter";
  const digits = (v, max, key) => {
    if (v === unknown) pending.add(key);
    else if (typeof v !== "string" || !/^\d+$/.test(v) || v.length > max)
      errors.add("Use a numeric string for " + key);
  };
  const content = (v) => {
    if (v === unknown) pending.add("content");
    else if (typeof v !== "string" || !v.length || v.length > 1024)
      errors.add("Supply 1 to 1024 characters of SMS content");
  };
  function bool(key) {
    const v = get(key);
    if (v === unknown) pending.add(key);
    else if (v !== absent && typeof v !== "boolean")
      errors.add("Use a boolean for " + key);
  }
  if (method) {
    if (adapter) {
      if (method === "isFailoverEligible") {
        if (get("$self") === absent)
          errors.add("Pass the original gateway error");
        else if (get("$self") === unknown && !r.structured("$self"))
          pending.add("gateway error");
        else
          warnings.add(
            "Only a sendsms refusal with code -10 is eligible for failover",
          );
        return;
      }
      errors.add("Use protected Dispatch messaging for SMSBoosting");
      if (get("sendAt") !== absent)
        errors.add("Schedule protected messages in the host queue");
      if (
        typeof get("to.address") === "string" &&
        !/^\+[1-9]\d{1,14}$/.test(get("to.address"))
      )
        errors.add("Use an E.164 SMS address");
      content(get("content.text"));
      return;
    }
    if (method === "receive") {
      r.limit("$self", 0);
      if (prod) warnings.add("Persist inbound messages before polling again");
      return;
    }
    if (method === "getBalance") {
      if (prod) warnings.add("Redact authenticated gateway URLs from logs");
      return;
    }
    if (method === "createJob") {
      r.text("job");
      r.text("numbers");
      r.text("content");
      if (get("job")?.length > 64 || get("numbers")?.length > 4096)
        errors.add("Check job and numbers lengths");
      for (const [key, max] of [
        ["numbersrc", 1],
        ["jobtype", 5],
        ["flash", 1],
      ]) {
        if (key === "numbersrc") r.required(key);
        r.limit(key, 0);
        r.range(key, max, 0);
      }
      if (prod)
        warnings.add(
          "Review recipient permission before creating a gateway job",
        );
      return;
    }
    if (method === "send") {
      digits(get("numbers"), 15, "numbers");
      content(get("content"));
    } else {
      const items = call.members("$self", "list");
      if (!items && get("$self") === unknown && !r.structured("$self"))
        pending.add(method);
      else if (!items && call.isArray("$self"))
        pending.add("large or dynamic array");
      else if (
        !items?.length ||
        items.length > (method === "getReports" ? 200 : 10000)
      )
        errors.add("Check the list size for " + method);
      else
        for (const item of items) {
          if (method === "getReports")
            digits(item.literal("$self"), Infinity, "report ID");
          else {
            digits(item.literal("numbers"), 15, "numbers");
            content(item.literal("content"));
          }
        }
    }
    if (prod && method !== "getReports")
      warnings.add("Raw gateway calls bypass Dispatch recipient preferences");
    return;
  }
  if (adapter || name === "createSmsBoostingClient") {
    for (const key of ["baseUrl", "account", "password"]) r.text(key);
    r.callback("fetch", true);
    if (typeof get("baseUrl") === "string") {
      try {
        const url = new URL(get("baseUrl"));
        if (
          url.protocol !== "https:" ||
          url.username ||
          url.password ||
          url.search ||
          url.hash
        )
          throw Error();
      } catch {
        errors.add(
          "Use HTTPS without credentials, query or fragment for baseUrl",
        );
      }
    }
    if (get("signing") !== absent && r.object("signing")) {
      r.text("signing.key");
      r.callback("signing.nextSequence");
      const value = call.argumentField(0, "signing.nextSequence")?.returned;
      if (typeof value === "number") {
        if (!Number.isSafeInteger(value) || value < 1)
          errors.add("Use a positive sequence");
        else
          warnings.add(
            "Use a shared increasing sequence instead of a constant",
          );
      }
    }
    if (
      prod &&
      ["password", "signing.key"].some((k) => typeof get(k) === "string")
    )
      warnings.add("Read gateway secrets from protected configuration");
    if (adapter) {
      r.optionalText("defaultSender");
      r.optionalText("schedulingTimeZone");
      if (typeof get("schedulingTimeZone") === "string")
        try {
          new Intl.DateTimeFormat("en", {
            timeZone: get("schedulingTimeZone"),
          });
        } catch {
          errors.add("Check schedulingTimeZone");
        }
      if (get("idempotencyStore") !== absent)
        r.methods(
          "idempotencyStore",
          "begin",
          "markExecuting",
          "markIndeterminate",
          "complete",
        );
    }
    return;
  }
  const drain = name === "drainSmsBoostingReports";
  bool("inline");
  bool("synthetic");
  if (!drain) {
    r.text("account");
    r.callback("verify");
    if (prod && call.argumentField(0, "verify")?.returned === true)
      errors.add("Authenticate the report before accepting it");
  } else {
    r.limit("limit");
    r.optionalText("streamId");
  }
  r.callback("onEvent", !drain && get("inline") !== true);
  const synthetic = get("synthetic");
  if (synthetic === unknown) pending.add("synthetic");
  else if (synthetic === true) {
    if (prod) errors.add("Keep synthetic report storage outside production");
    if (get("managed") !== absent) errors.add("Choose one report inbox mode");
    if (drain) r.methods("inbox", "claimPending", "complete");
    else r.methods("inbox", "enqueue");
  } else {
    if (synthetic !== absent) errors.add("Omit synthetic for managed reports");
    if (drain) r.range("limit", 500);
    if (r.object("managed")) {
      r.callback("managed.admit");
      r.callback("managed.drain");
      if (r.object("managed.scope")) {
        const provider = get("managed.scope.provider");
        if (provider === unknown) pending.add("provider");
        else if (provider !== "smsboosting")
          errors.add("Bind the report scope to smsboosting");
        for (const key of [
          "managed.scope.tenant",
          "managed.scope.account",
          "managed.scope.stream",
        ]) {
          r.text(key);
          if (get(key)?.length > 1024) errors.add("Shorten " + key);
        }
        if (
          !drain &&
          typeof get("account") === "string" &&
          typeof get("managed.scope.account") === "string" &&
          get("account") !== get("managed.scope.account")
        )
          errors.add("Match the report account to the managed inbox");
      }
    }
  }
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
