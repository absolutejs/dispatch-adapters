import { createHmac, timingSafeEqual } from "node:crypto";
import type {
  MessagingEvent,
  MessagingDeliveryStatus,
} from "@absolutejs/dispatch";

export function verifyWhatsAppChallenge(
  query: URLSearchParams,
  verifyToken: string,
): string | null {
  if (
    !verifyToken ||
    query.get("hub.mode") !== "subscribe" ||
    query.get("hub.verify_token") !== verifyToken
  )
    return null;
  return query.get("hub.challenge");
}

type Message = {
  id: string;
  timestamp: string;
  from: string;
  type: string;
  text?: { body: string };
};
type Status = {
  id: string;
  timestamp: string;
  recipient_id: string;
  status: string;
  errors?: { code: number; title?: string }[];
};
type Change = {
  field: string;
  value: {
    metadata?: { phone_number_id: string };
    messages?: Message[];
    statuses?: Status[];
  };
};
type Envelope = { object: string; entry: { changes: Change[] }[] };

export function decodeWhatsAppWebhook(
  rawBody: Uint8Array,
  signature: string | null,
  appSecret: string,
  phoneNumberId: string,
): MessagingEvent[] {
  if (
    !appSecret ||
    !phoneNumberId ||
    !signature ||
    !/^sha256=[a-f0-9]{64}$/.test(signature)
  )
    throw new Error("Invalid WhatsApp webhook credentials");
  const digest = createHmac("sha256", appSecret).update(rawBody).digest();
  if (!timingSafeEqual(digest, Buffer.from(signature.slice(7), "hex")))
    throw new Error("Invalid WhatsApp webhook signature");
  const body: Envelope = JSON.parse(new TextDecoder().decode(rawBody));
  const events: MessagingEvent[] = [];
  if (body.object !== "whatsapp_business_account") return events;
  const endpoint = (address: string) => ({
    transport: "whatsapp" as const,
    address,
  });
  const base = (id: string, timestamp: string) => {
    const occurredAt = Number(timestamp) * 1000;
    if (
      typeof id !== "string" ||
      !id.trim() ||
      !/^\d+$/.test(timestamp) ||
      !Number.isSafeInteger(occurredAt) ||
      occurredAt > 8_640_000_000_000_000
    )
      throw new Error("Invalid WhatsApp webhook message ID or timestamp");
    return {
      provider: "whatsapp-cloud",
      providerAccountId: phoneNumberId,
      messageId: id,
      occurredAt,
      actualTransport: "whatsapp" as const,
    };
  };
  for (const entry of body.entry)
    for (const { field, value } of entry.changes) {
      if (
        field !== "messages" ||
        value.metadata?.phone_number_id !== phoneNumberId
      )
        continue;
      for (const message of value.messages ?? []) {
        if (message.type !== "text" || typeof message.text?.body !== "string")
          continue;
        events.push({
          ...base(message.id, message.timestamp),
          kind: "inbound",
          eventId: `inbound:${phoneNumberId}:${message.id}`,
          from: endpoint(message.from),
          to: endpoint(phoneNumberId),
          content: { kind: "text", text: message.text.body },
        });
      }
      for (const item of value.statuses ?? []) {
        const status: MessagingDeliveryStatus = [
          "sent",
          "delivered",
          "read",
          "failed",
        ].includes(item.status)
          ? (item.status as MessagingDeliveryStatus)
          : "unknown";
        events.push({
          ...base(item.id, item.timestamp),
          kind: "delivery",
          eventId: `delivery:${phoneNumberId}:${item.id}:${item.status}`,
          from: endpoint(phoneNumberId),
          to: endpoint(item.recipient_id),
          status,
          providerStatus: item.status,
          errors: (item.errors ?? []).map((e) => ({
            code: String(e.code),
            title: e.title,
          })),
        });
      }
    }
  return events;
}
