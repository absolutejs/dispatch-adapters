import "../../tests/offline";
import { describe, expect, test } from "bun:test";
import {
  createInfobipAdapter,
  InfobipApiError,
  InfobipRejectedError,
} from "../src/index";

const answering = (status: number, body: unknown) =>
  createInfobipAdapter({
    apiKey: "key",
    baseUrl: "https://example.api.infobip.com",
    defaultSenders: { sms: "Shop" },
    fetch: async () =>
      new Response(JSON.stringify(body), {
        headers: { "content-type": "application/json" },
        status,
      }),
  });

const send = (status: number, body: unknown) =>
  answering(status, body).send({
    content: { kind: "text", text: "Hi" },
    to: { address: "+15551234567", transport: "sms" },
  });

const failure = (status: number, body: unknown) =>
  send(status, body).then(
    () => {
      throw new Error("expected the send to fail");
    },
    (error: unknown) => error,
  );

const kind = async (status: number, body: unknown) =>
  Reflect.get((await failure(status, body)) as object, "dispatchFailure");

const rejected = (name: string, description = "") => ({
  messages: [
    {
      destination: "15551234567",
      messageId: "m-1",
      status: { description, groupId: 5, groupName: "REJECTED", id: 0, name },
    },
  ],
});

describe("Infobip failures say what they mean", () => {
  test("refused credentials, rate limits and outages", async () => {
    expect(
      await kind(401, {
        requestError: { serviceException: { messageId: "UNAUTHORIZED" } },
      }),
    ).toBe("credentials");
    expect(await kind(403, {})).toBe("credentials");
    expect(await kind(429, {})).toBe("busy");
    expect(await kind(503, {})).toBe("down");
    expect(await failure(401, {})).toBeInstanceOf(InfobipApiError);
  });

  test("a bad recipient is the person's problem; a bad request is ours", async () => {
    expect(
      await kind(400, { description: "Invalid destination address" }),
    ).toBe("person");
    expect(await kind(400, { description: "Bad request body" })).toBe(
      "refused",
    );
    expect(
      await kind(400, { description: "Not enough credits on the account" }),
    ).toBe("allowance");
    expect(await kind(400, { errorCode: "NOT_ENOUGH_CREDITS" })).toBe(
      "allowance",
    );
  });

  test("a message Infobip accepted the request for but rejected fails", async () => {
    const error = await failure(200, rejected("REJECTED_NOT_ENOUGH_CREDITS"));
    expect(error).toBeInstanceOf(InfobipRejectedError);
    expect(Reflect.get(error as object, "dispatchFailure")).toBe("allowance");
    expect(Reflect.get(error as object, "messageId")).toBe("m-1");
    expect(await kind(200, rejected("REJECTED_SENDER"))).toBe("sender");
    expect(await kind(200, rejected("REJECTED_DND"))).toBe("person");
    expect(await kind(200, rejected("REJECTED_FLOODING_FILTER"))).toBe("busy");
    expect(
      await kind(
        200,
        rejected("REJECTED_SOMETHING_NEW", "Invalid destination"),
      ),
    ).toBe("person");
    expect(await kind(200, rejected("REJECTED_SOMETHING_NEW"))).toBe("refused");
  });

  test("a pending message is accepted", async () => {
    const result = await send(200, {
      messages: [
        {
          messageId: "m-2",
          status: {
            groupId: 1,
            groupName: "PENDING",
            name: "PENDING_ACCEPTED",
          },
        },
      ],
    });
    expect(result.id).toBe("m-2");
    expect(result.delivery?.attempts[0]?.status).toBe("accepted");
  });
});
