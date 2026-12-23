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
