import "../../tests/offline";
import { beforeEach, describe, expect, test } from "bun:test";
import {
  clearTwilioHealthLog,
  createTwilioHealthChecks,
  type TwilioHealthCheckName,
} from "../src/health";
import {
  createMemoryTwilioEventStreamStore,
  createMemoryTwilioIdempotencyStore,
  createPostgresTwilioIdempotencyStore,
  createTwilioAdapter,
  drainTwilioEventStreamInbox,
  TwilioSendError,
  type TwilioClientLike,
  type TwilioIdempotencyStore,
  type TwilioPostgresPool,
} from "../src/index";

const SERVICE_SID = "MG0123456789abcdef0123456789abcdef";
const ACCOUNT_SID = `AC${"0".repeat(32)}`;

const run = async (name: TwilioHealthCheckName) => {
  const check = createTwilioHealthChecks({ graceMs: 0 }).find(
    (definition) => definition.name === name,
  );
  if (!check) throw new Error(`no check ${name}`);
  return check.check();
};

const failing = (error: unknown, idempotencyStore?: TwilioIdempotencyStore) =>
  createTwilioAdapter({
    accountSid: ACCOUNT_SID,
    client: {
      messages: {
        create: async () => {
          throw error;
        },
      },
    } as unknown as TwilioClientLike,
    messagingServiceSid: SERVICE_SID,
    statusCallbackUrl: "https://app.example.com/twilio/status",
    ...(idempotencyStore ? { idempotencyStore } : {}),
  });

const send = (adapter: ReturnType<typeof failing>, idempotencyKey?: string) =>
  adapter
    .send({
      content: { kind: "text", text: "Hi" },
      ...(idempotencyKey ? { idempotencyKey } : {}),
      to: { address: "+15551234567", transport: "sms" },
    })
    .then(
      () => {
        throw new Error("expected the send to fail");
      },
      (thrown: unknown) => thrown,
    );

/* The shape of the Twilio SDK's RestException. */
const rest = (status: number, code: number, message = "Twilio said no") =>
  Object.assign(new Error(message), { code, moreInfo: "", status });

const kind = async (error: unknown) =>
  Reflect.get((await send(failing(error))) as object, "dispatchFailure");

beforeEach(() => clearTwilioHealthLog());

describe("Twilio failures say what they mean", () => {
  test("Twilio's error codes win over the HTTP status", async () => {
    expect(await kind(rest(400, 21610))).toBe("person");
    expect(await kind(rest(400, 21211))).toBe("person");
    expect(await kind(rest(400, 21212))).toBe("sender");
    expect(await kind(rest(400, 21608))).toBe("allowance");
    expect(await kind(rest(401, 20003))).toBe("credentials");
    expect(await kind(rest(429, 20429))).toBe("busy");
  });

  test("unknown codes fall back to the status; the SDK error is kept", async () => {
    expect(await kind(rest(503, 99999))).toBe("down");
    expect(await kind(rest(400, 99999))).toBe("refused");
    const original = rest(400, 21610);
    expect(await send(failing(original))).toBe(original);
    expect(Object.keys(original)).not.toContain("dispatchFailure");
    const plain = new Error("socket hang up");
    expect(await send(failing(plain))).toBe(plain);
    expect("dispatchFailure" in plain).toBe(false);
  });

  test("an error code in Twilio's answer", () => {
    expect(new TwilioSendError(30007, "filtered").dispatchFailure).toBe(
      "refused",
    );
    expect(new TwilioSendError(30034).dispatchFailure).toBe("sender");
    expect(new TwilioSendError(12345).dispatchFailure).toBe("refused");
  });
});

describe("twilio_store", () => {
  test("a database that can't be reached fails after three in a row", async () => {
    const down = {
      connect: async () => {
        throw Object.assign(new Error("connection refused"), {
          code: "ECONNREFUSED",
        });
      },
      query: async () => {
        throw Object.assign(new Error("connection refused"), {
          code: "ECONNREFUSED",
        });
      },
    } as unknown as TwilioPostgresPool;
    const store = createPostgresTwilioIdempotencyStore(down);
    for (const key of ["a", "b", "c"])
      await store
        .begin({ accountSid: ACCOUNT_SID, key }, "f")
        .catch(() => undefined);
    const result = await run("twilio_store");
    expect(result.status).toBe("fail");
    expect(result.message).toContain("can't be reached");
  });

  test("a conflicting payload is the store answering", async () => {
    const store = createMemoryTwilioIdempotencyStore();
    const scope = { accountSid: ACCOUNT_SID, key: "k" };
    await store.begin(scope, "first");
    for (let i = 0; i < 3; i += 1)
      await store.begin(scope, "second").catch(() => undefined);
    expect((await run("twilio_store")).status).toBe("pass");
  });
});

describe("twilio_handlers", () => {
  const event = (id: string) => ({
    data: {},
    id,
    source: "/twilio",
    specversion: "1.0" as const,
    time: new Date().toISOString(),
    type: "com.twilio.messaging.message.delivered",
  });

  test("a consumer that keeps failing fails", async () => {
    // Released claims wait for the drain.
    const later = createMemoryTwilioEventStreamStore();
    for (const id of ["a", "b", "c"]) {
      const claim = await later.begin(event(id));
      if (claim.claimToken) await later.release(id, claim.claimToken);
    }
    const result = await drainTwilioEventStreamInbox({
      synthetic: true as const,
      onEvent: () => {
        throw new Error("consumer broke");
      },
      store: later,
    });
    expect(result.errors).toHaveLength(3);
    const check = await run("twilio_handlers");
    expect(check.status).toBe("fail");
  });
});

describe("twilio_operations", () => {
  test("a keyed send that stopped mid-way warns on the next try", async () => {
    const store = createMemoryTwilioIdempotencyStore();
    const adapter = failing(new Error("socket hang up"), store);
    await send(adapter, "order-1");
    await send(adapter, "order-1");
    const result = await run("twilio_operations");
    expect(result.status).toBe("warn");
    expect(result.message).toContain("nobody knows");
  });
});
