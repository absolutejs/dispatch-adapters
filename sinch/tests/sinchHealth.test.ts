import "../../tests/offline";
import { describe, expect, test } from "bun:test";
import { createSinchAdapter, SinchApiError } from "../src/index";
import { createSinchReadinessHealthCheck } from "../src/health";

/* The shape @sinch/sdk-client's RequestFailedError has. */
const requestFailed = (statusCode: number, data?: unknown) =>
  Object.assign(new Error(`Request failed with ${statusCode}`), {
    data: data === undefined ? undefined : JSON.stringify(data),
    name: "RequestFailedError",
    statusCode,
  });

const failure = (error: unknown) =>
  createSinchAdapter({
    appId: "app",
    client: {
      conversation: {
        messages: {
          send: async () => {
            throw error;
          },
        },
      },
    } as never,
    defaultFrom: { sms: "+12025550199" },
    projectId: "project",
  })
    .send({
      content: { kind: "text", text: "Hi" },
      to: { address: "+12025550100", transport: "sms" },
    })
    .then(
      () => {
        throw new Error("expected the send to fail");
      },
      (thrown: unknown) => thrown,
    );

const kind = async (error: unknown) =>
  Reflect.get((await failure(error)) as object, "dispatchFailure");

const googleError = (code: number, status: string, message = "") => ({
  error: { code, message, status },
});

describe("Sinch failures say what they mean", () => {
  test("the Conversation API's statuses", async () => {
    expect(
      await kind(requestFailed(403, googleError(403, "PERMISSION_DENIED"))),
    ).toBe("credentials");
    expect(
      await kind(requestFailed(401, googleError(401, "UNAUTHENTICATED"))),
    ).toBe("credentials");
    expect(
      await kind(requestFailed(429, googleError(429, "RESOURCE_EXHAUSTED"))),
    ).toBe("busy");
    expect(
      await kind(requestFailed(503, googleError(503, "UNAVAILABLE"))),
    ).toBe("down");
  });

  test("a bad recipient is the person's problem; a bad request is ours", async () => {
    expect(
      await kind(
        requestFailed(
          400,
          googleError(
            400,
            "INVALID_ARGUMENT",
            "The recipient phone number is invalid",
          ),
        ),
      ),
    ).toBe("person");
    expect(
      await kind(
        requestFailed(
          400,
          googleError(400, "INVALID_ARGUMENT", "Unknown field 'foo'"),
        ),
      ),
    ).toBe("refused");
  });

  test("the SDK's own token failure, and the original kept as the cause", async () => {
    const original = new Error(
      "The authentication server did not return an access_token. Response keys: []",
    );
    const error = await failure(original);
    expect(error).toBeInstanceOf(SinchApiError);
    expect(Reflect.get(error as object, "dispatchFailure")).toBe("credentials");
    expect((error as Error).cause).toBe(original);
    const api = (await failure(
      requestFailed(403, googleError(403, "PERMISSION_DENIED")),
    )) as SinchApiError;
    expect(api.statusCode).toBe(403);
    expect(api.status).toBe("PERMISSION_DENIED");
  });

  test("other errors pass through unchanged", async () => {
    const plain = new Error("socket hang up");
    expect(await failure(plain)).toBe(plain);
  });
});

const WEBHOOK = "https://app.example/sinch";

const sinch = (
  overrides: {
    channels?: { channel: string; state: { status: string } }[];
    webhooks?: unknown[];
    fail?: unknown;
  } = {},
) => {
  let calls = 0;
  const client = {
    conversation: {
      app: {
        get: async () => {
          calls += 1;
          if (overrides.fail) throw overrides.fail;
          return {
            channel_credentials: overrides.channels ?? [
              { channel: "SMS", state: { status: "ACTIVE" } },
            ],
            id: "app",
          };
        },
      },
      webhooks: {
        list: async () => ({
          webhooks: overrides.webhooks ?? [
            {
              secret: "a-long-secret",
              target: WEBHOOK,
              target_type: "HTTP",
              triggers: [
                "MESSAGE_DELIVERY",
                "MESSAGE_INBOUND",
                "EVENT_INBOUND",
                "OPT_IN",
                "OPT_OUT",
              ],
            },
          ],
        }),
      },
    },
  };
  return { calls: () => calls, client: client as never };
};

describe("sinch_readiness", () => {
  const check = (client: never, now = () => 0) =>
    createSinchReadinessHealthCheck({
      appId: "app",
      client,
      now,
      requiredTransports: ["sms"],
      webhookUrl: WEBHOOK,
    });

  test("a complete setup passes, without counting launch attestations", async () => {
    const result = await check(sinch().client).check();
    expect(result.status).toBe("pass");
  });

  test("a removed webhook or an inactive channel fails", async () => {
    const gone = await check(sinch({ webhooks: [] }).client).check();
    expect(gone.status).toBe("fail");
    expect(gone.observed?.failing).toContain("webhook-binding");
    const inactive = await check(
      sinch({ channels: [{ channel: "SMS", state: { status: "PENDING" } }] })
        .client,
    ).check();
    expect(inactive.status).toBe("fail");
    expect(inactive.message).toContain("channel credential");
  });

  test("refused credentials fail; an unreadable Sinch only warns", async () => {
    expect(
      (await check(sinch({ fail: requestFailed(401) }).client).check()).status,
    ).toBe("fail");
    expect(
      (await check(sinch({ fail: requestFailed(503) }).client).check()).status,
    ).toBe("warn");
  });

  test("Sinch is asked once per cache window", async () => {
    let clock = 0;
    const fake = sinch();
    const definition = check(fake.client, () => clock);
    await definition.check();
    clock = 9 * 60_000;
    await definition.check();
    expect(fake.calls()).toBe(1);
    clock = 10 * 60_000;
    await definition.check();
    expect(fake.calls()).toBe(2);
  });

  test("a failed read is retried after a minute", async () => {
    let clock = 0;
    const fake = sinch({ fail: requestFailed(503) });
    const definition = check(fake.client, () => clock);
    await definition.check();
    clock = 60_000;
    await definition.check();
    expect(fake.calls()).toBe(2);
  });
});
