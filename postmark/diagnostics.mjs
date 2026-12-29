// Only inspect literal source. Never instantiate a Postmark client.
const targets = [
  {
    name: "createPostmarkAdapter",
    from: "@absolutejs/dispatch-postmark",
    methods: ["send"],
  },
];
function inspectDispatchPostmark(r, { absent, unknown }) {
  const { call, get, pending, warnings, errors } = r;
  if (call.method === "send") {
    errors.add(
      "Use Dispatch email so preferences and authorization are checked",
    );
    if (
      get("from") === absent &&
      call.receiverLiteral("defaultFrom") === absent
    )
      errors.add("Set from or defaultFrom");
    r.optionalText("from");
    if (get("text") === absent && get("html") === absent)
      errors.add("Include text or html");
    for (const key of ["to", "cc", "bcc"]) {
      if (key !== "to" && get(key) === absent) continue;
      const values = call
        .members(key, "list")
        ?.map((v) => v.literal("$self")) ?? [get(key)];
      if (
        !values.length ||
        values.some(
          (v) =>
            v !== unknown &&
            (typeof v !== "string" ||
              !/^[-a-zA-Z0-9_.+'%]+@[a-zA-Z0-9.-]+$/.test(v) ||
              /[\r\n]/.test(v)),
        )
      )
        errors.add("Supply explicit individual addresses for " + key);
    }
    if (
      call
        .members("headers", "registry")
        ?.some((h) => /^(to|cc|bcc|resent-|x-smtpapi)/i.test(h.name))
    )
      errors.add("Remove recipient overrides from headers");
    return;
  }
  r.methods("client", "sendEmail");
  r.optionalText("defaultFrom");
  r.optionalText("messageStream");
  for (const key of ["defaultFrom", "messageStream"]) {
    const v = get(key);
    if (typeof v === "string" && /[\r\n]/.test(v))
      errors.add("Use a single line for " + key);
  }
  if (
    typeof get("defaultFrom") === "string" &&
    !get("defaultFrom").includes("@")
  )
    warnings.add("Review defaultFrom against the verified sender");
  r.callback("mapMetadata", true);
  if (get("mapMetadata") !== absent) {
    const result = call.argumentField(0, "mapMetadata")?.returned;
    if (result !== unknown && result !== undefined)
      errors.add("Return an object from mapMetadata");
    const fields = call.members("mapMetadata", "returned");
    if (!fields) pending.add("mapMetadata output");
    for (const entry of fields ?? []) {
      const v = entry.literal("$self");
      if (entry.name === "Tag") {
        if (v === unknown && !entry.object("$self")) pending.add("Tag");
        else if (typeof v !== "string")
          errors.add("Return a string Tag from mapMetadata");
      } else if (entry.name === "Metadata") {
        const items = entry.entries("$self");
        if (!items && v === unknown && !entry.items("$self"))
          pending.add("Metadata");
        else if (
          !items ||
          items.some((item) => {
            const value = item.literal("$self");
            return value === unknown
              ? item.object("$self") || !!item.items("$self")
              : typeof value !== "string";
          })
        )
          errors.add("Return a string map for Metadata");
        else if (items.some((item) => item.literal("$self") === unknown))
          pending.add("Metadata values");
      } else
        warnings.add("Only Tag and Metadata are forwarded from mapMetadata");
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
          label: "dispatch-postmark diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspectDispatchPostmark);
  },
};
