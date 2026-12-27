// Run after building every workspace. No provider SDK may make a network request.
import { strict as assert } from "node:assert";
import { createDispatcher } from "@absolutejs/dispatch";
import { workspaces } from "../package.json";
const url = "https://example.invalid";
let touched = 0;
const offline = async () => {
  touched++;
  throw Error("network disabled");
};
globalThis.fetch = offline;
const opts = {
  bundleId: "x",
  keyId: "k",
  privateKey: "offline",
  teamId: "a",
  projectId: "p",
  appId: "x",
  apiKey: "offline",
  baseUrl: url,
  client: { send: offline },
  account: "x",
  password: "offline",
  accountId: "x",
  messagingProfileId: crypto.randomUUID(),
  webhookUrl: url,
  accountSid: "AC" + "a".repeat(32),
  messagingServiceSid: "MG" + "a".repeat(32),
  statusCallbackUrl: url,
  accessToken: "offline",
  phoneNumberId: "1234",
  graphVersion: "v22.0",
  fetch: offline,
};
for (const p of workspaces) {
  if (p === "push-postgres") continue;
  const mod = await import("../" + p + "/dist/index.js");
  const factory = Object.keys(mod).find((k) => /^create.*Adapter$/.test(k));
  assert(factory, p);
  const a = mod[factory](p === "fcm" ? { projectId: "site" } : opts);
  await assert.rejects(
    async () => a.send({}),
    /Dispatch authorization|Native push evidence/,
    p,
  );
  console.log("Standalone send blocked", p);
}
assert.equal(touched, 0);
const { createResendAdapter } = await import("../resend/dist/index.js");
let sends = 0;
const adapter = createResendAdapter({
  client: {
    emails: {
      send: async () => {
        sends++;
        return { data: { id: "offline" }, error: null };
      },
    },
  },
});
const message = {
  to: "test@example.invalid",
  from: "sender@example.invalid",
  subject: "fixture",
  text: "test",
  tenant: "test",
  idempotencyKey: "v11:one",
};
await assert.rejects(
  createDispatcher({
    synthetic: true,
    email: adapter,
    onError: () => {},
  }).email(message),
);
assert.equal(sends, 0);
let checks = 0;
const dispatcher = createDispatcher({
  email: adapter,
  protection: {
    tenant: "test",
    account: "offline",
    cutover: "v11",
    ledger: { durable: true, execute: (_, run) => run("fixture") },
    approve: async (ctx) => ({
      ...ctx,
      authorizationId: "test",
      expiresAt: Date.now() + 30000,
    }),
    authorize: async () => true,
    preferences: { verify: async () => ++checks !== 4 },
    retriesDisabled: async () => true,
    verifyAcceptance: async (ctx, r) =>
      ctx.provider === "resend" && r.id === "offline",
  },
});
assert.equal((await dispatcher.email(message)).id, "offline");
assert.equal(sends, 1);

await assert.rejects(
  dispatcher.email({ ...message, idempotencyKey: "v11:two" }),
  /suppressed/i,
);
assert.equal(checks, 4);
assert.equal(sends, 1);

// Dispatch puts a key on every protected send, so a text must go out without a
// second store, and one text must be one request.
const { Telnyx } = require("../telnyx/node_modules/telnyx");
const texts = [];
const answer = (body) => async () => {
  texts.push(1);
  return body;
};
const sid = "SM" + "2".repeat(32);
const routes = {
  telnyx: { messages: { send: answer({ data: { id: "one" } }) } },
  twilio: {
    messages: { create: answer({ sid, status: "queued", to: "", from: "" }) },
  },
  vonage: { messages: { send: answer({ messageUUID: "one" }) } },
};
const textThrough = async (name, client) => {
  const mod = await import("../" + name + "/dist/index.js");
  const factory = Object.keys(mod).find((k) => /^create.*Adapter$/.test(k));
  return createDispatcher({
    messaging: mod[factory]({ ...opts, client }),
    onError: () => {},
    protection: {
      tenant: "test",
      account: "offline",
      cutover: "v11",
      ledger: { durable: true, execute: (_, run) => run("fixture") },
      approve: async (ctx) => ({
        ...ctx,
        authorizationId: "test",
        expiresAt: Date.now() + 30000,
      }),
      authorize: async () => true,
      preferences: { verify: async () => true },
      retriesDisabled: async () => true,
      verifyAcceptance: async (ctx, r) => ctx.provider === name && !!r.id,
    },
  }).messaging({
    content: { kind: "text", text: "test" },
    from: { address: "+12025550101", transport: "sms" },
    idempotencyKey: "v11:text",
    tenant: "test",
    to: { address: "+12025550100", transport: "sms" },
  });
};
for (const [name, client] of Object.entries(routes)) {
  texts.length = 0;
  const sent = await textThrough(name, client);
  assert.ok(sent.id, name);
  assert.equal(texts.length, 1, name);
  console.log("Keyed text sent once without a second store", name);
}
let requests = 0;
const unanswered = new Telnyx({
  apiKey: "KEY_offline",
  fetch: async () => {
    requests++;
    return new Response("{}", { status: 503 });
  },
});
await assert.rejects(textThrough("telnyx", unanswered));
assert.equal(requests, 1, "Telnyx's own client must not repeat a text");
console.log("Telnyx makes one request per text");
