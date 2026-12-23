import "../../tests/offline";
import { describe, expect, test } from "bun:test";
import { createWhatsAppCloudAdapter, WhatsAppCloudError } from "../src/index";

const answering = (status: number, body: unknown) =>
  createWhatsAppCloudAdapter({
    accessToken: "token",
    fetch: (async () =>
      new Response(JSON.stringify(body), {
        headers: { "content-type": "application/json" },
        status,
      })) as unknown as typeof fetch,
    graphVersion: "v27.0",
    phoneNumberId: "123456",
  });

const failure = (status: number, body: unknown) =>
  answering(status, body)
    .send({
      content: { kind: "text", text: "Hi" },
      to: { address: "+15551234567", transport: "whatsapp" },
    })
    .then(
      () => {
        throw new Error("expected the send to fail");
      },
      (error: unknown) => error,
    );

const meta = (code: number) => ({
  error: { code, message: "Meta said no", type: "OAuthException" },
});

const kind = async (status: number, body: unknown) =>
  Reflect.get((await failure(status, body)) as object, "dispatchFailure");

describe("WhatsApp Cloud failures say what they mean", () => {
  test("Meta's error codes", async () => {
    expect(await kind(401, meta(190))).toBe("credentials");
    expect(await kind(400, meta(131026))).toBe("person");
    expect(await kind(400, meta(131047))).toBe("refused");
    expect(await kind(400, meta(131042))).toBe("allowance");
    expect(await kind(400, meta(133010))).toBe("sender");
    expect(await kind(429, meta(130429))).toBe("busy");
    expect(await kind(403, meta(200))).toBe("credentials");
    expect(await kind(400, meta(132001))).toBe("refused");
  });

  test("statuses without a code, and the message kept", async () => {
    expect(await kind(503, {})).toBe("down");
    expect(await kind(400, {})).toBe("refused");
    const error = await failure(400, meta(131026));
    expect(error).toBeInstanceOf(WhatsAppCloudError);
    expect((error as Error).message).toBe(
      "WhatsApp send failed (HTTP 400, Meta code 131026)",
    );
    expect((error as WhatsAppCloudError).code).toBe(131026);
  });
});
