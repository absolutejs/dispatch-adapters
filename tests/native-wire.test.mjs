import { mock, test } from "bun:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { generateKeyPairSync } from "node:crypto";
import { SQL } from "bun";
import * as d from "@absolutejs/dispatch";
import * as pg from "../push-postgres/dist/index.js";

test.skipIf(!process.env.DISPATCH_TEST_DATABASE_URL)(
  "native protocols and migration use real PostgreSQL with offline network modules",
  async () => {
    const db = new SQL(process.env.DISPATCH_TEST_DATABASE_URL);
    let count = 0,
      mode,
      receiptKey,
      attempt,
      fail = false,
      sequence = 0;
    const runner = {
      transaction: (fn) =>
        db.begin((tx) =>
          fn({
            query: async (q, args) => {
              if (fail && q.includes("invalid_reason='provider-invalid'"))
                throw Error("write unavailable");
              const rows = await tx.unsafe(q, args ?? []);
              return { rows, rowCount: rows.count };
            },
          }),
        ),
    };
    const store = pg.createPostgresPushSubscriptionStore(runner);
    const saved = new Map();
    const capture = d.createPostgresDispatchCapture(runner, {
      seal: async (k, v) => {
        saved.set(k, v);
        return k;
      },
      open: async (k) => saved.get(k),
    });
    const tenant = "native",
      userId = "test",
      target = { tenant, userId };
    const ledger = d.createPostgresDispatchLedger({
      runner,
      tenant,
      account: "account",
      results: {
        save: async (k, v) => {
          saved.set(k, v);
        },
        load: async (k) => saved.get(k),
      },
      verifyReview: async () => false,
    });
    const p = {
      account: "account",
      tenant,
      cutover: "push",
      ledger,
      authorize: async (a) => {
        if (a.provider) attempt = a;
        return true;
      },
      approve: async (ctx) => ({
        ...ctx,
        authorizationId: crypto.randomUUID(),
        expiresAt: Date.now() + 30000,
      }),
      preferences: { verify: async () => true },
      retriesDisabled: async () => true,
      verifyAcceptance: async (a, r) =>
        JSON.stringify(await capture.load(a)) === JSON.stringify(r),
      native: { capture, verifyRegistration: async () => true },
    };
    const stream = () =>
      Object.assign(new EventEmitter(), {
        destroy() {
          this.emit("close");
        },
        setEncoding() {},
      });
    const fakeConnect = () =>
      Object.assign(stream(), {
        close() {},
        request(headers) {
          const s = stream();
          s.end = (body) => {
            count++;
            receiptKey = JSON.parse(body).absolutePushReceipt;
            const invalid = ["invalid", "stale"].includes(mode);
            s.emit("response", {
              ":status": invalid ? 410 : 200,
              "apns-id": mode === "wrong" ? "wrong" : headers["apns-id"],
            });
            if (invalid)
              s.emit(
                "data",
                JSON.stringify({
                  reason: "Unregistered",
                  timestamp: mode === "stale" ? 1 : Date.now(),
                }),
              );
            if (mode === "lost") s.emit("error", Error("offline"));
            s.emit("end");
          };
          return s;
        },
      });
    const fakeRequest = (url, options, cb) => {
      const s = stream();
      s.end = (body) => {
        count++;
        const m = JSON.parse(body).message;
        receiptKey = m.data.absolutePushReceipt;
        if (mode === "lost") {
          s.emit("error", Error("offline"));
          s.emit("close");
          return;
        }
        const invalid = ["invalid", "stale"].includes(mode);
        const r = Object.assign(stream(), {
          complete: true,
          statusCode: invalid ? 404 : 200,
        });
        cb(r);
        const data = invalid
          ? {
              error: {
                code: 404,
                status: "NOT_FOUND",
                details: [
                  {
                    "@type":
                      "type.googleapis.com/google.firebase.fcm.v1.FcmError",
                    errorCode:
                      mode === "invalid"
                        ? "UNREGISTERED"
                        : "SENDER_ID_MISMATCH",
                  },
                ],
              },
            }
          : {
              name:
                "projects/" +
                (mode === "wrong" ? "other" : "project") +
                "/messages/" +
                count,
            };
        r.emit(
          "data",
          Buffer.from(
            mode === "large" ? "x".repeat(65537) : JSON.stringify(data),
          ),
        );
        r.emit("end");
        s.emit("close");
      };
      return s;
    };
    try {
      await db
        .unsafe(
          [
            pg.PUSH_SUBSCRIPTION_POSTGRES_SCHEMA,
            d.DISPATCH_SCHEMA_SQL,
            d.DISPATCH_CAPTURE_SQL,
          ].join(";"),
        )
        .simple();
      await db.unsafe(
        "INSERT INTO absolute_push_subscriptions(tenant,id,user_id,device_id,platform,token,credential_key,topics,enabled,created_at_ms,updated_at_ms,last_seen_at_ms) VALUES('native','legacy','test','phone','fcm','old','old','{}',true,1,1,1)",
      );
      await db.unsafe(pg.PUSH_SUBSCRIPTION_POSTGRES_SCHEMA).simple();
      const web = {
        tenant,
        userId: "alice",
        deviceId: "web",
        id: "browser",
        platform: "webpush",
        route: "webpush:key",
        subscription: {
          endpoint: "https://push.invalid/a",
          keys: { auth: "abc", p256dh: "def" },
        },
        enabled: true,
        topics: [],
        lastSeenAt: 2,
        createdAt: 1,
        updatedAt: 2,
      };
      const one = await store.upsert(web);
      await assert.rejects(
        store.upsert({ ...web, userId: "bob", deviceId: "fresh" }),
      );
      const race = await Promise.allSettled(
        [1, 2].map(() => store.upsert(web, one.revision)),
      );
      assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
      await assert.rejects(
        store.remove({ ...web, expectedRevision: one.revision }),
      );
      await store.remove({
        ...web,
        expectedRevision: race.find((r) => r.status === "fulfilled").value
          .revision,
      });
      await assert.rejects(store.upsert(web));
      const old = (await store.list(target))[0];
      assert(!old.revision && !old.route);
      await assert.rejects(
        store.disable({ tenant, id: old.id, reason: "legacy" }),
      );
      mock.module("node:http2", () => ({ connect: fakeConnect }));
      mock.module("node:https", () => ({ request: fakeRequest }));
      assert.equal((await import("node:https")).request, fakeRequest);
      assert.equal((await import("node:http2")).connect, fakeConnect);
      const { createApnsAdapter } = await import("../apns/dist/index.js");
      const { createFcmAdapter, validateFcmMessage } = await import(
        "../fcm/dist/index.js"
      );
      assert.throws(() =>
        createFcmAdapter({ projectId: "project", fetch: fakeRequest }),
      );
      assert.throws(() =>
        validateFcmMessage({
          to: "x",
          body: "x",
          metadata: { validateOnly: true },
        }),
      );
      const apple = {
        teamId: "team",
        bundleId: "app",
        keyId: "fixture",
        privateKey: generateKeyPairSync("ec", { namedCurve: "P-256" })
          .privateKey.export({ type: "pkcs8", format: "pem" })
          .toString(),
      };
      assert.throws(() => createApnsAdapter({ ...apple, transport: {} }));
      for (const platform of ["fcm", "apns"]) {
        let replace;
        const adapter =
          platform === "fcm"
            ? createFcmAdapter({
                projectId: "project",
                auth: {
                  getClient: async () => ({
                    getAccessToken: async () => {
                      if (mode === "race") await replace();
                      return "fixture";
                    },
                  }),
                },
              })
            : createApnsAdapter(apple);
        const lifecycle = d.createPushLifecycle({
          store,
          protection: p,
          adapterFor: () => adapter,
        });
        const input = {
          ...target,
          deviceId: "phone",
          topics: ["typed,topic", "quoted"],
          platform,
          token: "abcd",
          route: adapter.nativeRoute,
        };
        const send = (id, metadata) =>
          lifecycle.send(
            { tenant, subscriptionIds: [id] },
            {
              body: "offline",
              idempotencyKey: "push:" + sequence,
              ...(metadata ? { metadata } : {}),
            },
          );
        if (platform === "fcm")
          assert.equal((await send(old.id)).indeterminate, 1);
        for (mode of [
          "ok",
          "lost",
          "wrong",
          "stale",
          "invalid",
          "resume",
          "replace",
          ...(platform === "fcm" ? ["large", "race", "topic"] : []),
        ]) {
          sequence++;
          const s = await lifecycle.register({
            ...input,
            deviceId: "phone" + sequence,
            token: "abcd" + sequence.toString(16).padStart(2, "0"),
          });
          assert.deepEqual(s.topics, ["quoted", "typed,topic"]);
          replace = () =>
            lifecycle.register({
              ...input,
              deviceId: s.deviceId,
              id: s.id,
              expectedRevision: s.revision,
              token: "ffff" + sequence.toString(16).padStart(2, "0"),
            });
          const before = count;
          fail = mode === "resume" || mode === "replace";
          const replaceAfter = mode === "replace";
          if (fail) mode = "invalid";
          const result = await send(
            s.id,
            mode === "topic" ? { targetType: "topic" } : undefined,
          );
          if (mode === "ok") {
            assert.equal(result.accepted, 1);
            assert.equal(result.delivered, 0);
            assert.equal(receiptKey, (await capture.load(attempt)).push.key);
            assert.equal((await send(s.id)).accepted, 1);
          } else if (mode === "invalid" && !fail) {
            assert.equal(result.retired, 1);
            assert.equal(
              (await store.list({ tenant, ids: [s.id] }))[0].enabled,
              false,
            );
          } else {
            assert.equal(
              mode === "topic" ? result.suppressed : result.indeterminate,
              1,
              mode,
            );
            if (mode === "lost")
              assert.equal((await send(s.id)).indeterminate, 1);
            if (fail) {
              fail = false;
              if (replaceAfter) await replace();
              const outcome = await d.recoverNativePush(p, attempt, store);
              assert.equal(
                outcome.status,
                replaceAfter ? "superseded" : "retired",
              );
              if (replaceAfter)
                assert.equal(
                  (await store.list({ tenant, ids: [s.id] }))[0].enabled,
                  true,
                );
            }
          }
          assert.equal(
            count - before,
            ["race", "topic"].includes(mode) ? 0 : 1,
            mode,
          );
        }
        if (platform === "fcm") {
          mode = "direct";
          let audience = false;
          const direct = d.createDispatcher({
            protection: {
              ...p,
              native: { ...p.native, authorizeAudience: async () => audience },
            },
            push: adapter,
            onError: () => {},
          });
          const request = (key, type) =>
            direct.push({
              tenant,
              idempotencyKey: "push:" + key,
              body: "message",
              to: type === "topic" ? "public" : "'dogs' in topics",
              metadata: { targetType: type },
            });
          const before = count;
          await assert.rejects(request("deny", "topic"));
          assert.equal(count, before);
          audience = true;
          await assert.rejects(request("topic", "topic"));
          await assert.rejects(request("condition", "condition"));
          assert.equal(count, before);
        }
        adapter.dispose?.();
      }
    } finally {
      mock.restore();
      await db.close();
    }
  },
  20000,
);
