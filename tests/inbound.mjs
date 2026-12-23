import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { SQL } from "bun";
import * as d from "@absolutejs/dispatch";
import { createVerifiedResendAdapter } from "../resend/dist/index.js";
import { createInfobipWebhookHandler } from "../infobip/dist/index.js";
const db = new SQL(process.env.DISPATCH_TEST_DATABASE_URL);
let lost = false;
const runner = {
  transaction: (fn) =>
    db.begin((tx) =>
      fn({
        query: async (q, args) => {
          if (lost && q.startsWith("DELETE FROM absolute_dispatch_private"))
            throw Error("offline lost commit");
          const rows = await tx.unsafe(q, args ?? []);
          return { rows, rowCount: rows.count };
        },
      }),
    ),
};
const vault = new Map(),
  codec = {
    seal: async (k, v) => {
      const id = crypto.randomUUID();
      vault.set(k + id, v);
      return id;
    },
    open: async (k, id) => vault.get(k + id),
  };
const tenant = "tenant",
  inbox = (provider, account, recordStop) =>
    d.createPostgresDispatchInbox({
      recordStop,
      scope: { tenant, provider, account, stream: "one" },
      runner,
      codec,
      authorize: async () => true,
      verifyReview: async () => false,
    });
try {
  const root = process.cwd();
  const sdk = require(root + "/twilio/node_modules/twilio");
  const t = require(root + "/twilio/dist/index.js");
  const aws = require(root + "/aws-end-user-messaging/dist/index.js");
  const url = "https://example.invalid/callback",
    token = "offline",
    accountSid = "AC" + "1".repeat(32),
    messageSid = "SM" + "2".repeat(32);
  const event = {
    data: { accountSid, messageSid },
    id: "EZ" + "3".repeat(32),
    source: "twilio.messaging",
    specversion: "1.0",
    time: "2026-08-01T12:00:00.000Z",
    type: "com.twilio.messaging.message.delivered",
  };
  await db
    .unsafe(
      [
        d.DISPATCH_INBOX_SCHEMA_SQL,
        d.DISPATCH_CAPTURE_SQL,
        d.DISPATCH_SCHEMA_SQL,
        t.TWILIO_EVENT_STREAM_POSTGRES_SCHEMA,
        t.TWILIO_LIFECYCLE_POSTGRES_SCHEMA,
      ].join(";"),
    )
    .simple();
  for (const stream of [false, true]) {
    const managed = inbox(stream ? "twilio-events" : "twilio", accountSid);
    let calls = 0;
    const options = {
      managed,
      inline: true,
      publicUrl: url,
      resolveAccount: () => ({ accountSid, authTokens: [token] }),
      resolveAuthTokens: () => [token],
      onEvent: () => {
        calls++;
      },
    };
    const run = (
      stream
        ? t.createTwilioEventStreamProcessor
        : t.createTwilioWebhookProcessor
    )(options);
    const params = {
      AccountSid: accountSid,
      From: "+12025550199",
      MessageSid: messageSid,
      MessageStatus: "sent",
      To: "+12025550100",
    };
    const body = stream
      ? JSON.stringify([event])
      : new URLSearchParams(params).toString();
    const href = stream
      ? url + "?bodySHA256=" + sdk.getExpectedBodyHash(body)
      : url;
    const headers = {
      "content-type": stream
        ? "application/json"
        : "application/x-www-form-urlencoded",
      "x-twilio-signature": sdk.getExpectedTwilioSignature(
        token,
        href,
        stream ? {} : params,
      ),
    };
    if (!stream) {
      const order = [];
      const pipeline = t.createTwilioWebhookProcessor({
        ...options,
        managed: inbox("twilio", accountSid, async (input) => {
          assert.equal(input.scope.tenant, tenant);
          assert.equal(input.event.from.address, params.From);
          order.push("blocked");
          return true;
        }),
        consent: {
          resolveScopes: async () => [{ tenant }],
          ledger: {
            grant: async () => order.push("grant"),
            revoke: async () => order.push("revoked"),
          },
        },
        onEvent: () => order.push("handler"),
      });
      for (const opt of ["STOP", "START"]) {
        const values = { ...params, OptOutType: opt, Body: opt };
        const signed = () =>
          new Request(url, {
            method: "POST",
            headers: {
              ...headers,
              "x-twilio-signature": sdk.getExpectedTwilioSignature(
                token,
                url,
                values,
              ),
            },
            body: new URLSearchParams(values).toString(),
          });
        if (opt === "STOP") {
          const unavailable = t.createTwilioWebhookProcessor({
            ...options,
            managed: inbox("twilio", accountSid, async () => false),
            onEvent: () => order.push("unexpected"),
          });
          await assert.rejects(unavailable(signed()));
          assert.deepEqual(order, []);
        }
        await pipeline(signed());
      }
      assert.deepEqual(order, ["blocked", "revoked", "handler", "handler"]);
    }
    lost = true;
    await run(new Request(href, { headers, body, method: "POST" })).catch(
      () => {},
    );
    lost = false;
    assert.equal(calls, 1);
    await run(new Request(href, { headers, body, method: "POST" })).catch(
      () => {},
    );
    await (stream ? t.drainTwilioEventStreamInbox : t.drainTwilioWebhookInbox)(
      options,
    );
    assert.equal(calls, 1);
  }
  for (const id of ["expired", "good", "unknown"])
    await db.unsafe(
      "insert into absolute_twilio_event_stream_inbox(event_id,payload,received_at_ms,expires_at_ms) values($1,'{}',1,$2)",
      [id, id === "expired" ? 2 : Date.now() + 30000],
    );
  const managed = inbox("twilio-events", accountSid);
  const migrate = () =>
    t.importTwilioPending({
      client: {
        query: async (q, args) => ({ rows: await db.unsafe(q, args) }),
      },
      managed,
      review: {
        stoppedWriters: true,
        actor: "operator",
        reason: "offline",
        evidence: "ticket",
      },
      audit: async () => {},
      verifyPending: async ({ id }) =>
        id === "good" ? { ...event, id } : undefined,
    });
  assert.deepEqual(
    (await migrate()).map((x) => x.disposition),
    ["quarantined", "accepted", "quarantined"],
  );
  assert.equal((await migrate())[1].disposition, "duplicate");
  assert.equal(
    await managed.drain("twilio-events", (v) => assert.equal(v.id, "good")),
    1,
  );
  const req = (value) =>
    new Request(url, { method: "POST", body: JSON.stringify(value) });
  const ib = inbox("infobip", "customer"),
    seen = [];
  const handler = createInfobipWebhookHandler({
    managed: ib,
    verify: () => "customer",
    inline: true,
    onEvent: (v) => {
      seen.push(v);
    },
  });
  const item = { messageId: "message", status: { name: "UNDELIVERED" } };
  assert.equal((await handler(req({ results: [item, {}] }))).status, 400);
  assert.equal(seen.length, 0);
  assert.equal((await handler(req({ results: [item] }))).status, 202);
  await handler(req({ results: [item] }));
  assert.equal(seen.length, 1);
  assert.notEqual(seen[0].status, "delivered");
  for (const status of ["DELIVERY_FAILED", "UNDELIVERED"]) {
    const p = "aws-end-user-messaging",
      m = inbox(p, status);
    const handler = aws.createAwsEndUserMessagingEventHandler({
      managed: m,
      verify: () => status,
    });
    assert.equal(
      (await handler(req({ id: "e", detail: { messageId: status, status } })))
        .status,
      202,
    );
    assert.equal(
      await m.drain(p, (v) => assert.notEqual(v.status, "delivered")),
      1,
    );
  }
  const capture = d.createPostgresDispatchCapture(runner, codec);
  for (const sms of [false, true])
    for (const mismatch of [false, true]) {
      const account = sms ? accountSid : "mail",
        serviceSid = "MG" + "a".repeat(32),
        id = sms
          ? "MM" + (mismatch ? "1" : "2").repeat(32)
          : crypto.randomUUID();
      const bytes = Buffer.from("fixture");
      let posts = 0,
        sent;
      const json = (v) => Buffer.from(JSON.stringify(v));
      const fixture = {
        synthetic: true,
        respond: async (r) => {
          assert.equal(r.authorization, "fixture");
          if (r.body) {
            posts++;
            if (!sms) sent = JSON.parse(r.body);
            return json(sms ? { sid: id } : { id });
          }
          if (!sms)
            return json({ ...sent, id, ...(mismatch ? { bcc: [] } : {}) });
          if (r.media) return mismatch ? Buffer.from("wrong") : bytes;
          if (r.url.endsWith("Media.json"))
            return json({
              next_page_uri: null,
              media_list: [
                {
                  account_sid: account,
                  parent_sid: id,
                  sid: "ME" + "3".repeat(32),
                },
              ],
            });
          return json({
            sid: id,
            account_sid: account,
            direction: "outbound-api",
            messaging_service_sid: serviceSid,
            from: "+12025550100",
            to: "+12025550101",
            body: "fixture",
            num_media: "1",
          });
        },
      };
      const route = (
        sms ? t.createVerifiedTwilioAdapter : createVerifiedResendAdapter
      )({
        account,
        serviceSid,
        capture,
        fixture,
        mediaOrigins: ["https://example.invalid"],
        credential: async () => "offline",
      });
      const ledger = d.createPostgresDispatchLedger({
        tenant,
        account,
        runner,
        results: {
          save: async (k, v) => {
            vault.set(k, v);
          },
          load: async (k) => vault.get(k),
        },
        verifyReview: async () => false,
      });
      const channel = sms ? "messaging" : "email";
      const dispatch = d.createDispatcher({
        [channel]: route.adapter,
        onError: () => {},
        protection: {
          tenant,
          account,
          cutover: "new",
          ledger,
          preferences: { verify: async () => true },
          retriesDisabled: route.retriesDisabled,
          verifyAcceptance: route.verifyAcceptance,
          authorize: async () => true,
          approve: async ({ tenant, account, businessKey, fingerprint }) => ({
            tenant,
            account,
            businessKey,
            fingerprint,
            expiresAt: Date.now() + 30000,
            authorizationId: crypto.randomUUID(),
          }),
        },
      });
      const input = {
        tenant,
        idempotencyKey: "new:" + crypto.randomUUID(),
        ...(sms
          ? {
              to: { transport: "mms", address: "+12025550101" },
              from: { transport: "mms", address: "+12025550100" },
              content: {
                kind: "media",
                mediaUrls: ["https://example.invalid/p"],
                text: "fixture",
              },
              extensions: {
                twilio: {
                  sha256: [createHash("sha256").update(bytes).digest("hex")],
                },
              },
            }
          : {
              from: "sender@example.invalid",
              subject: "fixture",
              to: "to@example.invalid",
              cc: ["cc@example.invalid"],
              bcc: ["bcc@example.invalid"],
              html: "<b>fixture</b>",
              text: "fixture",
            }),
      };
      await assert.rejects(route.adapter.send(input));
      for (let i = 0; i < 2; i++)
        if (mismatch) await assert.rejects(dispatch[channel](input));
        else assert.equal((await dispatch[channel](input)).id, id);
      assert.equal(posts, 1);
    }
  console.log("PostgreSQL callbacks, cutover and independent receipts passed");
} finally {
  await db.close();
}
