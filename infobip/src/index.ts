import { recheckDispatchPermit } from "@absolutejs/dispatch";
import {
  dispatchInbox,
  type DispatchIntake,
  type DispatchInbox,
  readDispatchBody,
  assertDispatchBody,
} from "@absolutejs/dispatch";
import { consumeDispatchPermit } from "@absolutejs/dispatch";
import type {
  MessagingAdapter,
  MessagingContent,
  MessagingDeliveryEvent,
  MessagingDispatchResult,
  MessagingEvent,
  MessagingEventHandler,
  MessagingMessage,
  MessagingTransport,
} from "@absolutejs/dispatch";
import {
  drainWebhookInbox,
  type WebhookInboxStore,
} from "@absolutejs/reliability";

export {
  createMemoryWebhookInboxStore,
  createPostgresTransactionRunner,
  createPostgresWebhookInboxStore,
  WEBHOOK_INBOX_POSTGRES_SCHEMA,
  WEBHOOK_INBOX_POSTGRES_MIGRATION_0_2,
} from "@absolutejs/reliability";

declare module "@absolutejs/dispatch" {
  interface MessagingTransportRegistry {
    "apple-messages": { family: "ott" };
    instagram: { family: "ott" };
    line: { family: "ott" };
    messenger: { family: "ott" };
    "viber-bot": { family: "ott" };
    "viber-business": { family: "ott" };
  }
}

export type InfobipFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export type CreateInfobipAdapterOptions = {
  adaptationMode?: boolean;
  apiKey: string;
  baseUrl: string;
  channelNames?: Partial<Record<MessagingTransport, string>>;
  defaultSenders?: Partial<Record<MessagingTransport, string>>;
  deliveryWebhookUrl?: string;
  fetch?: InfobipFetch;
  seenWebhookUrl?: string;
  validateBeforeSend?: boolean;
};

/** What a failure says about the app's setup, read by `@absolutejs/dispatch`
 *  health: `"person"` is the recipient's problem, never the app's. */
type InfobipFailure =
  | "allowance"
  | "busy"
  | "credentials"
  | "down"
  | "error"
  | "person"
  | "refused"
  | "sender";

/* Infobip's rejection statuses (group REJECTED), by name. */
export const INFOBIP_REJECTIONS: Readonly<Record<string, InfobipFailure>> = {
  REJECTED_DESTINATION: "person",
  REJECTED_DESTINATION_NOT_REGISTERED: "person",
  REJECTED_DND: "person",
  REJECTED_FLOODING_FILTER: "busy",
  REJECTED_INVALID_DESTINATION: "person",
  REJECTED_NETWORK: "person",
  REJECTED_NOT_ENOUGH_CREDITS: "allowance",
  REJECTED_PREFIX_MISSING: "person",
  REJECTED_PREPAID_PACKAGE_EXPIRED: "allowance",
  REJECTED_ROUTE_NOT_AVAILABLE: "refused",
  REJECTED_SENDER: "sender",
  REJECTED_SOURCE: "sender",
  REJECTED_SYSTEM_ERROR: "down",
};

const recipientProblem =
  /\b(?:destination|recipient|phone number|msisdn|to)\b[^.]*\b(?:invalid|not valid|missing|unknown|blocked|unsubscribed|opted out)\b|\binvalid\b[^.]*\b(?:destination|recipient|phone number|msisdn)\b/iu;

const text = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (typeof value !== "object" || value === null) return "";
  return Object.values(value).map(text).join(" ");
};

const infobipFailure = (status: number, body: unknown): InfobipFailure => {
  if (status === 401 || status === 403) return "credentials";
  if (status === 402) return "allowance";
  if (status === 429) return "busy";
  if (status >= 500) return "down";
  const said = text(body);
  if (
    /NOT[_ ]ENOUGH[_ ]CREDITS?|insufficient (?:funds|balance|credits?)/iu.test(
      said,
    )
  )
    return "allowance";
  if (
    /\bsender\b[^.]*\b(?:invalid|not allowed|not registered|unknown)\b/iu.test(
      said,
    )
  )
    return "sender";
  if (recipientProblem.test(said)) return "person";
  return "refused";
};

export class InfobipApiError extends Error {
  readonly body: unknown;
  readonly status: number;
  readonly dispatchFailure: InfobipFailure;
  constructor(status: number, body: unknown) {
    super(`[dispatch-infobip] API request failed with HTTP ${status}`);
    this.name = "InfobipApiError";
    this.status = status;
    this.body = body;
    this.dispatchFailure = infobipFailure(status, body);
  }
}

/** Infobip took the request but rejected the message: `reason` is its
 *  status name, such as `REJECTED_NOT_ENOUGH_CREDITS`. */
export class InfobipRejectedError extends Error {
  readonly reason: string;
  readonly messageId: string | undefined;
  readonly dispatchFailure: InfobipFailure;
  constructor(reason: string, description: string, messageId?: string) {
    super(
      `[dispatch-infobip] message rejected: ${reason}${description ? ` (${description})` : ""}`,
    );
    this.name = "InfobipRejectedError";
    this.reason = reason;
    this.messageId = messageId;
    this.dispatchFailure =
      INFOBIP_REJECTIONS[reason] ??
      (recipientProblem.test(description) ? "person" : "refused");
  }
}

/* A message Infobip answered for but put in its REJECTED group. */
const rejection = (first: unknown) => {
  if (typeof first !== "object" || first === null) return undefined;
  const status = Reflect.get(first, "status");
  if (typeof status !== "object" || status === null) return undefined;
  const group = String(Reflect.get(status, "groupName") ?? "");
  const groupId = Reflect.get(status, "groupId");
  if (group.toUpperCase() !== "REJECTED" && groupId !== 5) return undefined;
  const messageId = Reflect.get(first, "messageId");
  return new InfobipRejectedError(
    String(Reflect.get(status, "name") ?? "REJECTED"),
    String(Reflect.get(status, "description") ?? ""),
    typeof messageId === "string" ? messageId : undefined,
  );
};

const CHANNELS: Partial<Record<MessagingTransport, string>> = {
  "apple-messages": "APPLE_MFB",
  instagram: "INSTAGRAM",
  line: "LINE",
  messenger: "MESSENGER",
  mms: "MMS",
  rcs: "RCS",
  sms: "SMS",
  "viber-bot": "VIBER_BOTS",
  "viber-business": "VIBER_BM",
  whatsapp: "WHATSAPP",
};

const normalizedBaseUrl = (value: string) => {
  const url = new URL(value.includes("://") ? value : `https://${value}`);
  return url.origin;
};

const buttons = (content: MessagingContent) =>
  content.kind === "rich" && content.actions?.length
    ? content.actions.map((action) => {
        if (action.kind === "reply")
          return {
            postbackData: action.payload,
            text: action.label,
            type: "REPLY",
          };
        if (action.kind === "url")
          return { text: action.label, type: "OPEN_URL", url: action.url };
        if (action.kind === "dial")
          return {
            phoneNumber: action.phoneNumber,
            text: action.label,
            type: "CALL",
          };
        return {
          latitude: action.latitude,
          longitude: action.longitude,
          text: action.label,
          type: "SHOW_LOCATION",
        };
      })
    : undefined;

const portableContent = (content: MessagingContent) => {
  if (content.kind === "text")
    return { body: { text: content.text, type: "TEXT" } };
  if (content.kind === "media") {
    if (content.mediaUrls.length !== 1)
      throw new Error(
        "[dispatch-infobip] portable media requires exactly one URL; use extensions.infobip for a validated provider-specific multi-part payload",
      );
    const url = content.mediaUrls[0];
    if (!url)
      throw new Error("[dispatch-infobip] media content requires a URL");
    return {
      body: {
        ...(content.text ? { text: content.text } : {}),
        type: "IMAGE",
        url,
      },
      ...(content.subject ? { header: { text: content.subject } } : {}),
    };
  }
  if (content.kind === "template")
    return {
      body: { type: "TEXT", ...(content.variables ?? {}) },
      template: { templateName: content.id },
    };
  return {
    body: {
      text: content.text,
      type: content.mediaUrl ? "IMAGE" : "TEXT",
      ...(content.mediaUrl ? { url: content.mediaUrl } : {}),
    },
    ...(content.title ? { header: { text: content.title } } : {}),
    ...(buttons(content) ? { buttons: buttons(content) } : {}),
  };
};

const rawExtension = (message: MessagingMessage) => {
  const value = message.extensions?.infobip;
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
};

const makeMessage = (
  options: CreateInfobipAdapterOptions,
  message: MessagingMessage,
) => {
  const raw = rawExtension(message);
  const channel =
    (typeof raw.channel === "string" ? raw.channel : undefined) ??
    options.channelNames?.[message.to.transport] ??
    CHANNELS[message.to.transport];
  if (!channel)
    throw new Error(
      `[dispatch-infobip] unsupported transport ${message.to.transport}`,
    );
  const sender =
    message.from?.address ?? options.defaultSenders?.[message.to.transport];
  if (!sender)
    throw new Error(
      `[dispatch-infobip] sender is required for ${message.to.transport}`,
    );
  if (message.fallbacks?.length && raw.failover === undefined)
    throw new Error(
      "[dispatch-infobip] provider failover settings are required at extensions.infobip.failover; validate them against your enabled channels",
    );
  const content = portableContent(message.content);
  return {
    ...raw,
    callbackData: JSON.stringify({
      ...(message.idempotencyKey
        ? { idempotencyKey: message.idempotencyKey }
        : {}),
      ...(message.tenant ? { tenant: message.tenant } : {}),
    }),
    channel,
    ...content,
    destinations: [{ to: message.to.address }],
    options: {
      adaptationMode: options.adaptationMode ?? true,
      ...((raw.options as Record<string, unknown> | undefined) ?? {}),
    },
    ...(message.sendAt ? { sendAt: message.sendAt } : {}),
    sender,
    ...(options.deliveryWebhookUrl || options.seenWebhookUrl
      ? {
          webhooks: {
            ...(options.deliveryWebhookUrl
              ? { delivery: { url: options.deliveryWebhookUrl } }
              : {}),
            ...(options.seenWebhookUrl
              ? { seen: { url: options.seenWebhookUrl } }
              : {}),
          },
        }
      : {}),
  };
};

const jsonResponse = async (response: Response) => {
  const body = await response.json().catch(() => undefined);
  if (!response.ok) throw new InfobipApiError(response.status, body);
  return body as Record<string, unknown> | undefined;
};

export const createInfobipAdapter = (
  options: CreateInfobipAdapterOptions,
): MessagingAdapter => {
  if (!options.apiKey.trim())
    throw new Error("[dispatch-infobip] apiKey is required");
  const origin = normalizedBaseUrl(options.baseUrl);
  const request = options.fetch ?? fetch;
  const post = async (path: string, body: unknown) =>
    jsonResponse(
      await request(`${origin}${path}`, {
        body: JSON.stringify(body),
        headers: {
          accept: "application/json",
          authorization: `App ${options.apiKey}`,
          "content-type": "application/json",
        },
        method: "POST",
        redirect: "error",
      }),
    );
  return {
    name: "infobip",
    send: async (message): Promise<MessagingDispatchResult> => {
      const permit = consumeDispatchPermit(message, "infobip");
      if (
        permit &&
        (Object.keys(rawExtension(message)).length ||
          options.channelNames?.[message.to.transport] !== undefined)
      )
        throw Error("Use explicit portable live sends");
      const payload = { messages: [makeMessage(options, message)] };
      if (options.validateBeforeSend)
        await post("/resource-management/1/messages/validate", payload);
      await recheckDispatchPermit(permit);
      const response = await post("/messages-api/1/messages", payload);
      const responses = response?.messages;
      const first = Array.isArray(responses) ? responses[0] : undefined;
      const rejected = rejection(first);
      if (rejected) throw rejected;
      const id =
        typeof first === "object" && first !== null && "messageId" in first
          ? String((first as Record<string, unknown>).messageId)
          : typeof response?.messageId === "string"
            ? response.messageId
            : undefined;
      return {
        at: Date.now(),
        delivery: {
          actualTransport: message.to.transport,
          attempts: [
            {
              actualTransport: message.to.transport,
              ...(id ? { providerMessageId: id } : {}),
              route: "primary",
              status: "accepted",
              transport: message.to.transport,
            },
          ],
          requestedTransport: message.to.transport,
        },
        ...(id ? { id } : {}),
        provider: "infobip",
      };
    },
  };
};

export const createInfobipOperationsClient = (options: {
  apiKey: string;
  baseUrl: string;
  fetch?: InfobipFetch;
}) => {
  const origin = normalizedBaseUrl(options.baseUrl);
  const request = options.fetch ?? fetch;
  const call = async (method: string, path: string, body?: unknown) =>
    jsonResponse(
      await request(`${origin}${path}`, {
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: {
          accept: "application/json",
          authorization: `App ${options.apiKey}`,
          "content-type": "application/json",
        },
        method,
      }),
    );
  return {
    createBrand: (input: Record<string, unknown>) =>
      call("POST", "/number-registration/1/brands", input),
    createCampaign: (input: Record<string, unknown>) =>
      call("POST", "/number-registration/1/campaigns", input),
    inspectBrand: (id: string) =>
      call("GET", `/number-registration/1/brands/${encodeURIComponent(id)}`),
    inspectCampaign: (id: string) =>
      call("GET", `/number-registration/1/campaigns/${encodeURIComponent(id)}`),
    registerCampaign: (id: string) =>
      call(
        "POST",
        `/number-registration/1/campaigns/${encodeURIComponent(id)}/registrations`,
      ),
    requestNumber: (input: Record<string, unknown>) =>
      call("POST", "/resources/1/requests", input),
  };
};

const eventStatus = (value: string): MessagingDeliveryEvent["status"] => {
  const status = value.toLowerCase();
  if (["delivered", "delivered_to_handset"].includes(status))
    return "delivered";
  if (["undelivered", "undeliverable", "delivery_failed"].includes(status))
    return "undeliverable";
  if (status.includes("read") || status.includes("seen")) return "read";
  if (status.includes("expire")) return "expired";
  if (status.includes("reject") || status.includes("fail")) return "failed";
  if (status.includes("send")) return "sent";
  return "unknown";
};

const transportFromChannel = (value: unknown): MessagingTransport => {
  const channel = String(value ?? "sms").toUpperCase();
  const found = Object.entries(CHANNELS).find(([, name]) => name === channel);
  return (found?.[0] ?? channel.toLowerCase()) as MessagingTransport;
};

const addressOf = (value: unknown) => {
  if (typeof value === "string") return value;
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const address = record.address ?? record.to ?? record.from;
  return typeof address === "string" ? address : undefined;
};

const objectOf = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const inboundContent = (item: Record<string, unknown>): MessagingContent => {
  const message = objectOf(item.message) ?? objectOf(item.content) ?? {};
  const body = objectOf(message.body) ?? objectOf(item.body) ?? {};
  const text = String(message.text ?? body.text ?? item.text ?? "");
  const url = message.url ?? body.url ?? item.url;
  if (typeof url === "string")
    return { kind: "media", mediaUrls: [url], ...(text ? { text } : {}) };
  return { kind: "text", text };
};

const webhookEvents = (body: string): MessagingEvent[] => {
  const payload = JSON.parse(body) as Record<string, unknown>;
  const entries = Array.isArray(payload.results)
    ? payload.results
    : Array.isArray(payload.messages)
      ? payload.messages
      : [payload];
  return entries.flatMap<MessagingEvent>((entry, index) => {
    if (typeof entry !== "object" || entry === null) return [];
    const item = entry as Record<string, unknown>;
    const messageId = String(item.messageId ?? item.messageID ?? "");
    if (!messageId) return [];
    const statusObject =
      typeof item.status === "object" && item.status !== null
        ? (item.status as Record<string, unknown>)
        : undefined;
    const isDelivery =
      statusObject !== undefined ||
      typeof item.status === "string" ||
      item.doneAt !== undefined ||
      item.seenAt !== undefined;
    const transport = transportFromChannel(item.channel);
    const from = addressOf(item.from);
    const to = addressOf(item.to ?? item.destination);
    const time =
      item.doneAt ?? item.seenAt ?? item.receivedAt ?? item.receivedTimestamp;
    const occurredAt =
      time == null
        ? Date.now()
        : typeof time === "number" ||
            (typeof time === "string" && /^\d+$/.test(time))
          ? Number(time)
          : typeof time === "string"
            ? Date.parse(time)
            : NaN;
    if (!isDelivery && from)
      return [
        {
          content: inboundContent(item),
          eventId: String(item.eventId ?? `${messageId}:inbound:${index}`),
          from: { address: from, transport },
          kind: "inbound" as const,
          messageId,
          occurredAt,
          provider: "infobip",
          ...(to ? { to: { address: to, transport } } : {}),
        },
      ];
    const providerStatus = String(
      statusObject?.name ?? item.status ?? "unknown",
    );
    return [
      {
        errors: statusObject?.description
          ? [{ detail: String(statusObject.description) }]
          : [],
        eventId: String(
          item.eventId ??
            `${messageId}:${providerStatus}:${item.doneAt ?? index}`,
        ),
        kind: "delivery" as const,
        messageId,
        occurredAt,
        provider: "infobip",
        providerStatus,
        // Preserve the provider status and the existing durable event key.
        status:
          item.status === undefined &&
          item.doneAt == null &&
          item.seenAt != null &&
          Number.isFinite(occurredAt)
            ? "read"
            : eventStatus(providerStatus),
      },
    ];
  });
};

export const createInfobipWebhookHandler =
  (options: {
    managed?: DispatchInbox;
    synthetic?: true;
    inline?: boolean;
    inbox?: WebhookInboxStore<string>;
    streamId?: string;
    verify: (
      headers: Headers,
      body: string,
    ) => Promise<boolean | string> | boolean | string;
    onEvent?: MessagingEventHandler;
  }) =>
  async (request: Request) => {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const body = await readDispatchBody(request);
    const managed = dispatchInbox(options as DispatchIntake, "infobip");
    const verified = await options.verify(request.headers, body);
    if (managed ? verified !== managed.scope.account : verified !== true)
      return new Response("unauthorized", { status: 401 });
    try {
      JSON.parse(body);
    } catch {
      return new Response("invalid JSON", { status: 400 });
    }
    if (managed) {
      const raw = JSON.parse(body);
      if (
        !raw ||
        typeof raw !== "object" ||
        Array.isArray(raw) ||
        (raw.results !== undefined && raw.messages !== undefined)
      )
        return new Response(null, { status: 400 });
      const parts = raw.results ?? raw.messages ?? [raw];
      if (!Array.isArray(parts) || !parts.length || parts.length > 500)
        return new Response(null, { status: 400 });
      const rows = [];
      for (const item of parts) {
        if (!item || typeof (item.messageId ?? item.messageID) !== "string")
          return new Response(null, { status: 400 });
        if (
          !(item.messageId ?? item.messageID).trim() ||
          item.results !== undefined ||
          item.messages !== undefined ||
          (item.eventId !== undefined &&
            (typeof item.eventId !== "string" || !item.eventId.trim())) ||
          !(typeof item.status === "string"
            ? item.status.trim()
            : item.status !== undefined
              ? typeof item.status?.name === "string" && item.status.name.trim()
              : item.seenAt != null || addressOf(item.from))
        )
          return new Response(null, { status: 400 });
        const [value] = webhookEvents(JSON.stringify(item));
        if (
          !value ||
          !Number.isSafeInteger(value.occurredAt) ||
          value.occurredAt < 0 ||
          value.occurredAt > 8640000000000000 ||
          !value.eventId
        )
          return new Response(null, { status: 400 });
        rows.push({
          id: value.eventId,
          value,
          receivedTime:
            (item.doneAt ??
              item.seenAt ??
              item.receivedAt ??
              item.receivedTimestamp) == null,
        });
      }
      await managed.admit(
        "infobip",
        managed.scope.account,
        rows,
        options.inline ? options.onEvent : undefined,
      );
      return new Response(null, { status: 202 });
    }
    const digest = Buffer.from(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)),
    ).toString("hex");
    const id = request.headers.get("x-request-id") ?? `infobip:${digest}`;
    const now = Date.now();
    await options.inbox!.enqueue(
      {
        eventId: id,
        occurredAt: now,
        payload: body,
        provider: "infobip",
        streamId: options.streamId ?? "messages-api",
      },
      now,
    );
    return new Response(null, { status: 202 });
  };

export const drainInfobipWebhookInbox = async (options: {
  managed?: DispatchInbox;
  synthetic?: true;
  inline?: boolean;
  inbox?: WebhookInboxStore<string>;
  streamId?: string;
  limit?: number;
  onEvent: MessagingEventHandler;
}) => {
  const managed = dispatchInbox(options as DispatchIntake, "infobip");
  if (managed) {
    const completed = await managed.drain(
      "infobip",
      (v) => options.onEvent(v),
      options.limit,
    );
    return { completed, claimed: completed };
  }
  const completed = await drainWebhookInbox({
    provider: "infobip",
    ...(options.streamId === undefined ? {} : { streamId: options.streamId }),
    handler: async ({ payload }) => {
      for (const event of webhookEvents(payload)) await options.onEvent(event);
    },
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    store: options.inbox!,
  });
  return { claimed: completed, completed };
};
