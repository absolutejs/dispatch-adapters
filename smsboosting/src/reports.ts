import {
  dispatchInbox,
  type DispatchIntake,
  type DispatchInbox,
  readDispatchBody,
  assertDispatchBody,
} from "@absolutejs/dispatch";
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

function reportTime(time: string) {
  if (!/^\d{14}$/.test(time)) throw Error("Invalid report timestamp");
  const iso =
    time.slice(0, 4) +
    "-" +
    time.slice(4, 6) +
    "-" +
    time.slice(6, 8) +
    "T" +
    time.slice(8, 10) +
    ":" +
    time.slice(10, 12) +
    ":" +
    time.slice(12, 14) +
    ".000Z";
  const value = Date.parse(iso);
  if (!Number.isFinite(value) || new Date(value).toISOString() !== iso)
    throw Error("Invalid report timestamp");
  return value;
}
export function createSmsBoostingReportHandler(options: {
  managed?: DispatchInbox;
  synthetic?: true;
  inline?: boolean;
  inbox?: WebhookInboxStore<MessagingDeliveryEvent>;
  account: string;
  onEvent?: MessagingEventHandler;
  verify: (request: Request, body: string) => boolean | Promise<boolean>;
}) {
  return async (request: Request) => {
    if (request.method !== "PUT")
      return new Response(null, { status: 405, headers: { allow: "PUT" } });
    const body = await readDispatchBody(request);
    if ((await options.verify(request, body)) !== true)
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
              occurredAt: reportTime(time),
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
    const managed = dispatchInbox(options as DispatchIntake, "smsboosting");
    if (managed) {
      await managed.admit(
        "smsboosting",
        options.account,
        events.map((value) => ({ id: value.eventId, value })),
        options.inline ? options.onEvent : undefined,
      );
      return new Response(null, { status: 200 });
    }
    for (const event of events) {
      await options.inbox!.enqueue(
        {
          eventId: event.eventId,
          occurredAt: event.occurredAt,
          payload: event,
          provider: "smsboosting",
          streamId: options.account,
        },
        now,
      );
    }
    return new Response(null, { status: 200 });
  };
}

export async function drainSmsBoostingReports(options: {
  managed?: DispatchInbox;
  synthetic?: true;
  inline?: boolean;
  inbox?: WebhookInboxStore<MessagingDeliveryEvent>;
  onEvent: MessagingEventHandler;
  limit?: number;
  streamId?: string;
}) {
  const managed = dispatchInbox(options as DispatchIntake, "smsboosting");
  if (managed) {
    const completed = await managed.drain(
      "smsboosting",
      (v) => options.onEvent(v),
      options.limit,
    );
    return completed;
  }
  return drainWebhookInbox({
    provider: "smsboosting",
    ...(options.streamId === undefined ? {} : { streamId: options.streamId }),
    store: options.inbox!,
    limit: options.limit,
    handler: ({ payload }) => Promise.resolve(options.onEvent(payload)),
  });
}
