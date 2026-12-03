import type {
  MessagingDeliveryEvent,
  MessagingEventHandler,
} from "@absolutejs/dispatch";
import {
  drainWebhookInbox,
  fingerprintPayload,
  type WebhookInboxStore,
} from "@absolutejs/reliability";
import { numericText } from "./client";

export function createSmsBoostingReportHandler(options: {
  inbox: WebhookInboxStore<MessagingDeliveryEvent>;
  account: string;
  verify: (request: Request, body: string) => boolean | Promise<boolean>;
}) {
  return async (request: Request) => {
    if (request.method !== "PUT")
      return new Response(null, { status: 405, headers: { allow: "PUT" } });
    const body = await request.text();
    if (!(await options.verify(request, body)))
      return new Response(null, { status: 401 });
    const now = Date.now();
    let events: MessagingDeliveryEvent[];
    try {
      const batch = JSON.parse(body);
      if (
        batch.type !== "report" ||
        !Array.isArray(batch.array) ||
        batch.cnt !== batch.array.length ||
        batch.cnt > 50
      )
        throw new Error();
      events = await Promise.all(
        batch.array.map(
          async (row: unknown): Promise<MessagingDeliveryEvent> => {
            if (
              !Array.isArray(row) ||
              row.length !== 5 ||
              typeof row[4] !== "string" ||
              !Number.isInteger(row[3])
            )
              throw new Error();
            const messageId = numericText(row[0]),
              number = numericText(row[1]),
              time = numericText(row[2]);
            const eventId =
              "smsboosting:" +
              (await fingerprintPayload([
                options.account,
                messageId,
                number,
                time,
                row[3],
              ]));
            return {
              eventId,
              provider: "smsboosting",
              messageId,
              kind: "delivery",
              occurredAt: now,
              actualTransport: "sms",
              providerStatus: String(row[3]),
              status: row[3] === 0 ? "sent" : "failed",
              errors: row[3] === 0 ? [] : [{ detail: row[4] }],
            };
          },
        ),
      );
    } catch {
      return new Response(null, { status: 400 });
    }
    for (const event of events) {
      const claim = await options.inbox.accept(
        {
          eventId: event.eventId,
          occurredAt: now,
          payload: event,
          provider: "smsboosting",
          streamId: options.account,
        },
        { now, leaseMs: 1 },
      );
      if (claim.token) await options.inbox.release(event.eventId, claim.token);
    }
    return new Response(null, { status: 200 });
  };
}

export function drainSmsBoostingReports(options: {
  inbox: WebhookInboxStore<MessagingDeliveryEvent>;
  onEvent: MessagingEventHandler;
  limit?: number;
}) {
  return drainWebhookInbox({
    store: options.inbox,
    limit: options.limit,
    handler: ({ payload }) => Promise.resolve(options.onEvent(payload)),
  });
}
