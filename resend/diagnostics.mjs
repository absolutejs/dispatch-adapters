// Inspect source only. Never run the SDK, credential supplier or verifier.
const from = "@absolutejs/dispatch-resend";
const targets = [
  { from, name: "createResendAdapter", methods: ["send"] },
  {
    from,
    name: "createVerifiedResendAdapter",
    methods: ["lookup", "retriesDisabled", "verifyAcceptance"],
  },
  {
    from,
    name: "createResendEffectAdapterDriver",
    methods: ["execute", "reconciliationReference"],
  },
  { from, name: "createResendEffectQueryDriver", methods: ["query"] },
  { from, name: "normalizeResendEffectWebhook" },
  { from, name: "verifyResendEffectWebhook" },
];
function inspectDispatchResend(r, { absent, unknown }) {
  const { call, get, prod, errors, warnings, pending } = r;
  const exact = (value, expected, key) => {
    if (value === unknown) pending.add(key);
    else if (value !== expected) errors.add("Check the Resend " + key);
  };
  function effectId(v) {
    if (v === unknown) pending.add("effectId");
    else if (typeof v !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(v))
      errors.add("Use a tag-safe effectId of 1 to 256 characters");
  }
  function content() {
    if (get("text") === absent && get("html") === absent)
      errors.add("Include text or html content");
  }
  function email() {
    const addresses = call
      .members("to", "list")
      ?.map((x) => x.literal("$self")) ?? [get("to")];
    if (addresses.includes(unknown)) pending.add("to");
    if (
      !addresses.length ||
      addresses.some(
        (x) => x !== unknown && (typeof x !== "string" || !x.trim()),
      )
    )
      errors.add("Supply nonblank recipients");
    r.text("subject");
    r.text("from");
    content();
  }
  const arg = (key) => call.argumentLiteral(1, key);
  const clientFactory = (i) => {
    const cb = call.argumentCallback(i);
    if (cb === unknown) pending.add("clientForKey");
    else if (cb !== true) errors.add("Supply a clientForKey function");
  };
  switch (call.name) {
    case "createResendAdapter":
      if (call.method) {
        errors.add("Use Dispatch email for protected sends");
        if (
          get("from") === absent &&
          call.receiverLiteral("defaultFrom") === absent
        )
          errors.add("Set from or defaultFrom");
        content();
        return;
      }
      r.optionalText("defaultFrom");
      if (
        typeof get("defaultFrom") === "string" &&
        /[\r\n]/.test(get("defaultFrom"))
      )
        errors.add("Use a single line for defaultFrom");
      if (r.object("client")) r.methods("client.emails", "send");
      r.callback("tagsFromMetadata", true);
      if (get("tagsFromMetadata") !== absent) {
        const result = call.argumentField(0, "tagsFromMetadata")?.returned;
        if (result !== unknown && result !== undefined)
          errors.add("Return an array or undefined from tagsFromMetadata");
      }
      return;
    case "createVerifiedResendAdapter":
      if (call.method) {
        r.text("account");
        exact(get("provider"), "resend", "provider");
        const account = call.receiverLiteral("account");
        if (
          typeof account === "string" &&
          typeof get("account") === "string" &&
          account !== get("account")
        )
          errors.add("Use the configured account for this attempt");
        if (call.method === "verifyAcceptance") {
          exact(arg("provider"), "resend", "receipt provider");
          if (arg("id") === absent || arg("at") === absent)
            errors.add("Include the captured receipt ID and time");
        }
        return;
      }
      r.text("account");
      r.callback("credential");
      r.methods("capture", "load", "save");
      if (typeof call.argumentField(0, "credential")?.returned === "string")
        warnings.add("Read the credential from protected configuration");
      if (get("fixture") !== absent && r.object("fixture")) {
        exact(get("fixture.synthetic"), true, "fixture mode");
        r.callback("fixture.respond");
        if (prod)
          errors.add("Keep verified Resend fixtures outside production");
      }
      return;
    case "createResendEffectAdapterDriver":
      if (call.method === "execute") {
        email();
        exact(arg("effect"), "email.send", "effect");
        exact(arg("destination"), "https://api.resend.com", "destination");
        effectId(arg("effectId"));
        const credentials = call.argumentMembers(1, "credentials", "list");
        if (!credentials) {
          if (arg("credentials") === unknown) pending.add("credentials");
          else errors.add("Supply SDK credentials");
        } else {
          const fields = {
            adapterAlias: "RESEND_API_KEY",
            mode: "provider-sdk",
            destination: "https://api.resend.com",
          };
          const matches = credentials.filter((item) =>
            Object.entries(fields).every(
              ([key, value]) =>
                item.literal(key) === unknown || item.literal(key) === value,
            ),
          );
          if (!matches.length)
            errors.add("Bind RESEND_API_KEY to the provider SDK");
          else if (
            !matches.some((item) =>
              Object.keys(fields).every((key) => item.literal(key) !== unknown),
            )
          )
            pending.add("credential binding");
        }

        return;
      }
      if (call.method === "reconciliationReference") {
        if (get("id") === absent)
          warnings.add("No resource reference can be retained without an ID");
        else r.text("id");
        return;
      }
      for (const key of ["tenant", "account", "cutover"]) r.text(key);
      for (const key of [
        "authorize",
        "approve",
        "verifyAcceptance",
        "retriesDisabled",
      ])
        r.callback(key);
      r.methods("preferences", "verify");
      if (r.object("ledger")) {
        exact(get("ledger.durable"), true, "ledger durability");
        r.callback("ledger.execute");
      }
      clientFactory(1);
      return;
    case "createResendEffectQueryDriver":
      if (!call.method) {
        clientFactory(0);
        return;
      }
      effectId(get("effectId"));
      exact(
        get("reconciliationReference.adapterId"),
        "absolutejs.dispatch-resend",
        "reference adapter",
      );
      exact(
        get("reconciliationReference.provider"),
        "resend",
        "reference provider",
      );
      r.text("reconciliationReference.resourceId");
      exact(
        arg("credential.destination"),
        "https://api.resend.com",
        "credential destination",
      );
      exact(arg("credential.mode"), "provider-sdk", "credential mode");
      exact(
        arg("credential.adapterAlias"),
        "RESEND_API_KEY",
        "credential alias",
      );
      if (arg("signal") === absent)
        errors.add("Supply the query cancellation signal");
      return;
    case "verifyResendEffectWebhook":
      for (const key of [
        "headers.id",
        "headers.timestamp",
        "headers.signature",
        "tenantId",
        "payload",
        "webhookSecret",
      ])
        r.text(key);
      r.limit("receivedAt", 0);
      if (prod && typeof get("webhookSecret") === "string")
        warnings.add("Load webhookSecret from protected configuration");
      if (
        typeof get("headers.timestamp") === "string" &&
        !/^\d+$/.test(get("headers.timestamp"))
      )
        errors.add("Use Unix seconds for headers.timestamp");
      return;
    case "normalizeResendEffectWebhook":
      for (const key of [
        "tenantId",
        "deliveryId",
        "event.data.email_id",
        "event.created_at",
        "event.type",
      ])
        r.text(key);
      r.required("receivedAt");
      r.limit("receivedAt", 0);
      effectId(get("event.data.tags.abs_effect"));
      const type = get("event.type");
      if (
        typeof type === "string" &&
        (!type.startsWith("email.") || type === "email.received")
      )
        errors.add("Use outbound email events");
      const when = get("event.created_at");
      if (typeof when === "string" && !Number.isFinite(Date.parse(when)))
        errors.add("Check event.created_at");
      if (prod)
        warnings.add("Verify the raw webhook before normalizing evidence");
  }
}
export default {
  contract: 1,
  check(context) {
    if (!context.reviewSource)
      return [
        {
          id: "source",
          label: "dispatch-resend diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspectDispatchResend);
  },
};
