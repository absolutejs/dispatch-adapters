import "../../tests/offline";
import { describe, expect, test } from "bun:test";
import { createVonageReadinessHealthCheck } from "../src/health";
import { createVonageAdapter, type VonageClientLike } from "../src/index";

const WEBHOOK = "https://app.example.com/webhooks/vonage";

/* The shape of @vonage/vetch's VetchError: the HTTP `Response` it failed on. */
class VetchError extends Error {
  constructor(
    message: string,
    readonly config: unknown,
    readonly response: Response,
  ) {
    super(message);
  }
}

const problem = (status: number, title: string, detail = "") =>
  new VetchError(
    `Request failed with status code ${status}`,
    {} as never,
    new Response(JSON.stringify({ detail, title, type: "about:blank" }), {
      headers: { "content-type": "application/problem+json" },
      status,
    }),
  );

const failure = (error: unknown) =>
  createVonageAdapter({
    apiKey: "api-key",
    client: {
      messages: {
        send: async () => {
          throw error;
        },
      },
    } as unknown as VonageClientLike,
    defaultFrom: { sms: "+12025550199" },
    webhookUrl: WEBHOOK,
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

describe("Vonage failures say what they mean", () => {
  test("the problem document's title and detail", async () => {
    expect(await kind(problem(429, "Throttled"))).toBe("busy");
    expect(await kind(problem(402, "Low balance"))).toBe("allowance");
    expect(
      await kind(problem(422, "Invalid params", "Invalid or missing MSISDN")),
    ).toBe("person");
    expect(await kind(problem(422, "Illegal Sender Address - rejected"))).toBe(
      "sender",
    );
    expect(await kind(problem(401, "Unauthorized"))).toBe("credentials");
  });

  test("statuses alone, and the SDK error kept", async () => {
    expect(await kind(problem(503, "Service Unavailable"))).toBe("down");
    expect(await kind(problem(422, "Something new"))).toBe("refused");
    const original = problem(429, "Throttled");
    const thrown = await failure(original);
    expect(thrown).toBe(original);
    expect(thrown).toBeInstanceOf(VetchError);
    const plain = new Error("socket hang up");
    expect(await failure(plain)).toBe(plain);
    expect("dispatchFailure" in plain).toBe(false);
  });
});

const application = (
  messages: Record<string, unknown> | undefined,
  fail?: unknown,
) => {
  let calls = 0;
  return {
    calls: () => calls,
    client: {
      applications: {
        getApplication: async () => {
          calls += 1;
          if (fail) throw fail;
          return { capabilities: { messages }, id: "app-1" };
        },
      },
    } as never,
  };
};

const bound = {
  version: "v1",
  webhooks: {
    inboundUrl: { address: `${WEBHOOK}/inbound`, httpMethod: "POST" },
    statusUrl: { address: `${WEBHOOK}/status`, httpMethod: "POST" },
  },
};

describe("vonage_readiness", () => {
  const check = (client: never, now = () => 0) =>
    createVonageReadinessHealthCheck({
      applicationId: "app-1",
      client,
      inboundWebhookUrl: `${WEBHOOK}/inbound`,
      now,
      statusWebhookUrl: `${WEBHOOK}/status`,
    });

  test("an application sending to the app passes", async () => {
    expect((await check(application(bound).client).check()).status).toBe(
      "pass",
    );
  });

  test("a moved status webhook fails", async () => {
    const moved = await check(
      application({
        ...bound,
        webhooks: {
          ...bound.webhooks,
          statusUrl: { address: "https://old.example.com", httpMethod: "POST" },
        },
      }).client,
    ).check();
    expect(moved.status).toBe("fail");
    expect(moved.observed?.failing).toEqual(["status-webhook"]);
  });

  test("refused credentials fail, an outage warns, answers are cached", async () => {
    expect(
      (
        await check(
          application(bound, problem(401, "Unauthorized")).client,
        ).check()
      ).status,
    ).toBe("fail");
    expect(
      (
        await check(
          application(bound, problem(503, "Unavailable")).client,
        ).check()
      ).status,
    ).toBe("warn");
    let clock = 0;
    const fake = application(bound);
    const definition = check(fake.client, () => clock);
    await definition.check();
    clock = 5 * 60_000;
    await definition.check();
    expect(fake.calls()).toBe(1);
  });
});
