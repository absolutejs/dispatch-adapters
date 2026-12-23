import "../../tests/offline";
import { describe, expect, test } from "bun:test";
import {
  createSmsBoostingAdapter,
  SmsBoostingApiError,
  SmsBoostingHttpError,
} from "../src/index";

const adapter = (fetch: (url: URL, init: RequestInit) => Promise<Response>) =>
  createSmsBoostingAdapter({
    account: "acct",
    baseUrl: "https://gateway.example/api",
    fetch,
    password: "secret",
  });

const answering = (status: number, body: unknown) =>
  adapter(
    async () =>
      new Response(JSON.stringify(body), {
        headers: { "content-type": "application/json" },
        status,
      }),
  );

const failure = (sender: ReturnType<typeof adapter>) =>
  sender
    .send({
      content: { kind: "text", text: "Hi" },
      to: { address: "+15551234567", transport: "sms" },
    })
    .then(
      () => {
        throw new Error("expected the send to fail");
      },
      (error: unknown) => error,
    );

const kind = async (sender: ReturnType<typeof adapter>) =>
  Reflect.get((await failure(sender)) as object, "dispatchFailure");

describe("SMSBoosting failures say what they mean", () => {
  test("the gateway's documented status codes", async () => {
    expect(await kind(answering(200, { status: -1 }))).toBe("credentials");
    expect(await kind(answering(200, { status: -2 }))).toBe("credentials");
    expect(await kind(answering(200, { status: -13 }))).toBe("credentials");
    expect(await kind(answering(200, { status: -10 }))).toBe("allowance");
    expect(await kind(answering(200, { status: -9 }))).toBe("person");
    expect(await kind(answering(200, { status: -3 }))).toBe("refused");
    expect(await kind(answering(200, { status: -12 }))).toBe("refused");
    expect(await failure(answering(200, { status: -1 }))).toBeInstanceOf(
      SmsBoostingApiError,
    );
  });

  test("HTTP errors and an unreachable gateway", async () => {
    expect(await kind(answering(503, {}))).toBe("down");
    expect(await kind(answering(429, {}))).toBe("busy");
    expect(await kind(answering(403, {}))).toBe("credentials");
    const unreachable = await failure(
      adapter(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    expect(unreachable).toBeInstanceOf(SmsBoostingHttpError);
    expect((unreachable as Error).message).toContain("outcome is unknown");
    expect(Reflect.get(unreachable as object, "dispatchFailure")).toBe("down");
  });
});
