import "../../tests/offline";
import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import {
  createWhatsAppCloudAdapter,
  decodeWhatsAppWebhook,
  verifyWhatsAppChallenge,
} from "../src";

test("sends positional template parameters and returns the accepted message ID", async () => {
  const adapter = createWhatsAppCloudAdapter({
    accessToken: "token",
    graphVersion: "v27.0",
    phoneNumberId: "123",
    templateLanguage: "en_US",
    fetch: Object.assign(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        expect(String(url)).toBe(
          "https://graph.facebook.com/v27.0/123/messages",
        );
        const payload = JSON.parse(String(init?.body));
        expect(payload.template.components[0].parameters).toEqual([
          { type: "text", text: "first" },
          { type: "text", text: "second" },
        ]);
        return Response.json({ messages: [{ id: "wamid.1" }] });
      },
      { preconnect: fetch.preconnect },
    ),
  });
  const result = await adapter.send({
    to: { transport: "whatsapp", address: "+15555550123" },
    content: {
      kind: "template",
      id: "example",
      variables: { "2": "second", "1": "first" },
    },
  });
  expect(result.id).toBe("wamid.1");
});

test("authenticates raw webhook bytes, scopes by number and handles batched events", () => {
  const body = Buffer.from(
    JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: "123" },
                messages: [
                  {
                    id: "a",
                    type: "text",
                    text: { body: "hello" },
                    from: "456",
                    timestamp: "10",
                  },
                ],
                statuses: [
                  {
                    id: "b",
                    recipient_id: "456",
                    status: "read",
                    timestamp: "11",
                  },
                ],
              },
            },
          ],
        },
      ],
    }),
  );
  const signature =
    "sha256=" + createHmac("sha256", "secret").update(body).digest("hex");
  expect(
    decodeWhatsAppWebhook(body, signature, "secret", "123").map((e) => e.kind),
  ).toEqual(["inbound", "delivery"]);
  expect(decodeWhatsAppWebhook(body, signature, "secret", "987")).toEqual([]);
  expect(() =>
    decodeWhatsAppWebhook(body, signature, "wrong", "123"),
  ).toThrow();
  const query = new URLSearchParams({
    "hub.mode": "subscribe",
    "hub.challenge": "1234",
    "hub.verify_token": "abc",
  });
  expect(verifyWhatsAppChallenge(query, "abc")).toBe("1234");
  expect(verifyWhatsAppChallenge(query, "other")).toBeNull();
});

test("an empty schedule cannot fall through to an immediate send", async () => {
  let calls = 0;
  const adapter = createWhatsAppCloudAdapter({
    accessToken: "token",
    phoneNumberId: "123",
    graphVersion: "v27.0",
    fetch: Object.assign(
      async () => {
        calls++;
        return Response.json({ messages: [{ id: "accepted" }] });
      },
      { preconnect: fetch.preconnect },
    ),
  });
  await expect(
    adapter.send({
      sendAt: "",
      to: { transport: "whatsapp", address: "+15555550123" },
      content: { kind: "text", text: "test" },
    }),
  ).rejects.toThrow("Scheduling");
  expect(calls).toBe(0);
});
test("blank provider IDs cannot confirm acceptance", async () => {
  const adapter = createWhatsAppCloudAdapter({
    accessToken: "token",
    phoneNumberId: "123",
    graphVersion: "v27.0",
    fetch: Object.assign(
      async () => Response.json({ messages: [{ id: "  " }] }),
      { preconnect: fetch.preconnect },
    ),
  });
  await expect(
    adapter.send({
      to: { transport: "whatsapp", address: "+15555550123" },
      content: { kind: "text", text: "test" },
    }),
  ).rejects.toThrow("message ID");
});
for (const item of [
  { id: " ", timestamp: "10" },
  { id: 123, timestamp: "10" },
  { id: "a", timestamp: "999999999999999999999" },
  { id: "a", timestamp: "9".repeat(320) },
]) {
  test(
    "reject malformed signed delivery " +
      String(item.id) +
      " timestamp length " +
      item.timestamp.length,
    () => {
      const body = Buffer.from(
        JSON.stringify({
          object: "whatsapp_business_account",
          entry: [
            {
              changes: [
                {
                  field: "messages",
                  value: {
                    metadata: { phone_number_id: "123" },
                    statuses: [
                      { ...item, status: "sent", recipient_id: "456" },
                    ],
                  },
                },
              ],
            },
          ],
        }),
      );
      const signature =
        "sha256=" + createHmac("sha256", "secret").update(body).digest("hex");
      expect(() =>
        decodeWhatsAppWebhook(body, signature, "secret", "123"),
      ).toThrow("message ID or timestamp");
    },
  );
}
