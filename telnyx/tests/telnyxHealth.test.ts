import "../../tests/offline";
import { describe, expect, test } from "bun:test";
import { Telnyx } from "telnyx";
import { createTelnyxReadinessHealthCheck } from "../src/health";
import { createTelnyxAdapter, type TelnyxClientLike } from "../src/index";

const PROFILE = "4000eba1-a0c0-4562-b3fc-2c963f66afa6";

const failing = (error: unknown) =>
  createTelnyxAdapter({
    accountId: "org-1",
    client: {
      messages: {
        rcs: {
          send: async () => {
            throw error;
          },
        },
        schedule: async () => {
          throw error;
        },
        send: async () => {
          throw error;
        },
      },
    } as unknown as TelnyxClientLike,
    messagingProfileId: PROFILE,
    webhookUrl: "https://app.example.com/webhooks/telnyx/messaging",
  });

const failure = (error: unknown) =>
  failing(error)
    .send({
      content: { kind: "text", text: "Hi" },
      to: { address: "+15551234567", transport: "sms" },
    })
    .then(
      () => {
        throw new Error("expected the send to fail");
      },
      (thrown: unknown) => thrown,
    );

const apiError = (status: number | undefined, code?: string) =>
  Telnyx.APIError.generate(
    status,
    code === undefined ? undefined : { errors: [{ code, title: "t" }] },
    undefined,
    status === undefined ? undefined : new Headers(),
  );

const kind = async (error: unknown) =>
  Reflect.get((await failure(error)) as object, "dispatchFailure");

describe("Telnyx failures say what they mean", () => {
  test("Telnyx's own error codes win over the HTTP status", async () => {
    expect(await kind(apiError(400, "40300"))).toBe("person");
    expect(await kind(apiError(422, "40310"))).toBe("person");
    expect(await kind(apiError(422, "40010"))).toBe("sender");
    expect(await kind(apiError(400, "40011"))).toBe("busy");
    expect(await kind(apiError(401, "10009"))).toBe("credentials");
  });

  test("statuses, an empty balance and a lost connection", async () => {
    expect(await kind(apiError(403))).toBe("credentials");
    expect(await kind(apiError(429))).toBe("busy");
    expect(await kind(apiError(500))).toBe("down");
    expect(await kind(apiError(422, "99999"))).toBe("refused");
    expect(
      await kind(
        Telnyx.APIError.generate(
          402,
          { errors: [{ detail: "Insufficient funds to send" }] },
          undefined,
          new Headers(),
        ),
      ),
    ).toBe("allowance");
    expect(await kind(new Telnyx.APIConnectionError({}))).toBe("down");
  });

  test("the SDK's error is kept, so instanceof checks still work", async () => {
    const original = apiError(400, "40300");
    const thrown = await failure(original);
    expect(thrown).toBe(original);
    expect(thrown).toBeInstanceOf(Telnyx.BadRequestError);
    expect(Object.keys(thrown as object)).not.toContain("dispatchFailure");
  });

  test("other errors pass through untouched", async () => {
    const plain = new Error("boom");
    expect(await failure(plain)).toBe(plain);
    expect("dispatchFailure" in plain).toBe(false);
  });
});

const telnyx = (
  profile: { enabled?: boolean; webhook_url?: string } = {},
  fail?: unknown,
) => {
  let calls = 0;
  return {
    calls: () => calls,
    client: {
      messaging: { rcs: { agents: { retrieve: async () => ({ data: {} }) } } },
      messagingProfiles: {
        retrieve: async () => {
          calls += 1;
          if (fail) throw fail;
          return {
            data: {
              enabled: true,
              id: PROFILE,
              webhook_url: "https://app.example.com/hook",
              ...profile,
            },
          };
        },
      },
    },
  };
};

describe("telnyx_readiness", () => {
  const check = (client: ReturnType<typeof telnyx>["client"], now = () => 0) =>
    createTelnyxReadinessHealthCheck({
      client,
      messagingProfileId: PROFILE,
      now,
      webhookUrl: "https://app.example.com/hook",
    });

  test("an enabled profile sending to the app passes", async () => {
    expect((await check(telnyx().client).check()).status).toBe("pass");
  });

  test("a moved webhook or a disabled profile fails", async () => {
    const moved = await check(
      telnyx({ webhook_url: "https://old.example.com/hook" }).client,
    ).check();
    expect(moved.status).toBe("fail");
    expect(moved.observed?.failing).toEqual(["webhook-bound"]);
    expect(
      (await check(telnyx({ enabled: false }).client).check()).status,
    ).toBe("fail");
  });

  test("refused credentials fail, an outage warns, and answers are cached", async () => {
    expect((await check(telnyx({}, apiError(401)).client).check()).status).toBe(
      "fail",
    );
    expect((await check(telnyx({}, apiError(503)).client).check()).status).toBe(
      "warn",
    );
    let clock = 0;
    const fake = telnyx();
    const definition = check(fake.client, () => clock);
    await definition.check();
    clock = 5 * 60_000;
    await definition.check();
    expect(fake.calls()).toBe(1);
  });
});
