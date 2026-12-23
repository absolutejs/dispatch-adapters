import {
  dispatchInbox,
  type DispatchIntake,
  type DispatchInbox,
  readDispatchBody,
  assertDispatchBody,
} from "@absolutejs/dispatch";
import { verify } from "node:crypto";
import type {
  MessagingConsentLedger,
  MessagingConsentScope,
} from "@absolutejs/compliance";
import {
  deliverWebhookClaim,
  drainWebhookInbox,
  type WebhookInboxStore,
} from "@absolutejs/reliability";
import type {
  MessagingConsentEvent,
  MessagingDeliveryEvent,
  MessagingDeliveryStatus,
  MessagingInboundEvent,
  MessagingTransport,
} from "@absolutejs/dispatch";

type TelnyxProviderEvent = {
  provider: "telnyx";
  providerData: Readonly<Record<string, unknown>>;
};

export type TelnyxDeliveryEvent = MessagingDeliveryEvent & TelnyxProviderEvent;
export type TelnyxInboundEvent = MessagingInboundEvent & TelnyxProviderEvent;
export type TelnyxConsentEvent = MessagingConsentEvent & TelnyxProviderEvent;

export type TelnyxWebhookEvent =
  | TelnyxConsentEvent
  | TelnyxDeliveryEvent
  | TelnyxInboundEvent;

export type TelnyxWebhookEnvelope = {
  data?: {
    event_type?: string;
    id?: string;
    occurred_at?: string;
    payload?: Record<string, unknown>;
  };
};

export type TelnyxWebhookAccountConfiguration = {
  accountId: string;
  messagingProfileIds?: ReadonlyArray<string>;
  publicKeys: ReadonlyArray<string>;
};

export type CreateTelnyxWebhookProcessorOptions = {
  consentLedger?: MessagingConsentLedger;
  handler: (event: TelnyxWebhookEvent) => Promise<void> | void;
  managed?: DispatchInbox;
  synthetic?: true;
  inline?: boolean;
  inbox?: WebhookInboxStore<TelnyxWebhookEvent>;
  now?: () => number;
  replayToleranceMs?: number;
  resolveAccount: (
    organizationId: string,
  ) =>
    | Promise<TelnyxWebhookAccountConfiguration | undefined>
    | TelnyxWebhookAccountConfiguration
    | undefined;
  resolveConsentScopes?: (
    event: TelnyxConsentEvent,
  ) =>
    | Promise<
        ReadonlyArray<Omit<MessagingConsentScope, "recipient" | "transport">>
      >
    | ReadonlyArray<Omit<MessagingConsentScope, "recipient" | "transport">>;
  retentionMs?: number;
};

export class TelnyxWebhookError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "TelnyxWebhookError";
    this.status = status;
  }
}

const E164 = /^\+[1-9]\d{1,14}$/;
const transportOf = (value: unknown): MessagingTransport => {
  const normalized = String(value ?? "SMS").toLowerCase();
  if (normalized === "mms" || normalized === "rcs" || normalized === "whatsapp")
    return normalized;
  return "sms";
};
const addressOf = (value: unknown) => {
  if (typeof value === "string") return value;
  if (value !== null && typeof value === "object") {
    const row = value as Record<string, unknown>;
    return typeof row.phone_number === "string" ? row.phone_number : undefined;
  }
  return undefined;
};

const normalizedStatus = (status: string): MessagingDeliveryStatus => {
  const value = status.toLowerCase();
  if (value === "delivered") return "delivered";
  if (
    [
      "undelivered",
      "undeliverable",
      "delivery_failed",
      "delivery_unconfirmed",
    ].includes(value)
  )
    return value === "delivery_unconfirmed" ? "unknown" : "undeliverable";
  if (value.includes("fail")) return "failed";
  if (value === "queued" || value === "sending" || value === "sent")
    return value;
  if (value === "expired" || value === "read" || value === "scheduled")
    return value;
  return "unknown";
};

const normalize = (
  envelope: TelnyxWebhookEnvelope,
  organizationId: string,
): TelnyxWebhookEvent => {
  const data = envelope.data;
  const eventId = data?.id;
  const payload = data?.payload;
  const messageId = typeof payload?.id === "string" ? payload.id : undefined;
  if (
    data === undefined ||
    payload === undefined ||
    eventId === undefined ||
    messageId === undefined ||
    data.event_type === undefined
  ) {
    throw new TelnyxWebhookError(400, "invalid Telnyx webhook envelope");
  }
  const occurredAt = Date.parse(data.occurred_at ?? "");
  if (!Number.isFinite(occurredAt))
    throw new TelnyxWebhookError(400, "invalid occurred_at");
  const actualTransport = transportOf(payload.type);
  const firstTo = Array.isArray(payload.to) ? payload.to[0] : payload.to;
  const from = addressOf(payload.from);
  const to = addressOf(firstTo);
  if (
    data.event_type === "message.sent" ||
    data.event_type === "message.finalized"
  ) {
    const errors = Array.isArray(payload.errors)
      ? payload.errors.map((error) => {
          const row = error as Record<string, unknown>;
          return {
            ...(row.code === undefined ? {} : { code: String(row.code) }),
            ...(row.detail === undefined ? {} : { detail: String(row.detail) }),
            ...(row.title === undefined ? {} : { title: String(row.title) }),
          };
        })
      : [];
    const providerStatus =
      typeof (firstTo as Record<string, unknown> | undefined)?.status ===
      "string"
        ? String((firstTo as Record<string, unknown>).status)
        : data.event_type === "message.sent"
          ? "sent"
          : "unknown";
    return {
      actualTransport,
      errors,
      eventId,
      kind: "delivery",
      messageId,
      occurredAt,
      provider: "telnyx",
      providerAccountId: organizationId,
      providerData: payload,
      providerStatus,
      status: normalizedStatus(providerStatus),
      ...(to === undefined
        ? {}
        : { to: { address: to, transport: actualTransport } }),
    };
  }
  if (data.event_type !== "message.received") {
    throw new TelnyxWebhookError(
      400,
      `unsupported Telnyx event ${data.event_type}`,
    );
  }
  const body = typeof payload.text === "string" ? payload.text : undefined;
  const keyword = body?.trim().toUpperCase();
  if (
    from !== undefined &&
    keyword !== undefined &&
    [
      "STOP",
      "UNSUBSCRIBE",
      "CANCEL",
      "END",
      "QUIT",
      "START",
      "UNSTOP",
      "HELP",
      "INFO",
    ].includes(keyword)
  ) {
    return {
      action: ["START", "UNSTOP"].includes(keyword)
        ? "grant"
        : ["HELP", "INFO"].includes(keyword)
          ? "help"
          : "revoke",
      eventId,
      from: { address: from, transport: actualTransport },
      keyword,
      kind: "consent",
      messageId,
      occurredAt,
      provider: "telnyx",
      providerAccountId: organizationId,
      providerData: payload,
    };
  }
  const mediaUrls = Array.isArray(payload.media)
    ? payload.media.flatMap((item) => {
        const row = item as Record<string, unknown>;
        return typeof row.url !== "string"
          ? []
          : [
              {
                url: row.url,
              },
            ];
      })
    : [];
  return {
    actualTransport,
    content:
      mediaUrls.length === 0
        ? { kind: "text", text: body ?? "" }
        : {
            kind: "media",
            mediaUrls: mediaUrls.map(({ url }) => url),
            ...(body === undefined ? {} : { text: body }),
          },
    eventId,
    ...(from === undefined
      ? {}
      : { from: { address: from, transport: actualTransport } }),
    ...(typeof payload.postback_data === "string"
      ? { interaction: { payload: payload.postback_data } }
      : {}),
    kind: "inbound",
    messageId,
    occurredAt,
    provider: "telnyx",
    providerAccountId: organizationId,
    providerData: payload,
    ...(to === undefined
      ? {}
      : { to: { address: to, transport: actualTransport } }),
  };
};

const organizationOf = (envelope: TelnyxWebhookEnvelope) => {
  const value = envelope.data?.payload?.organization_id;
  if (typeof value !== "string" || value.length === 0) {
    throw new TelnyxWebhookError(400, "organization_id is required");
  }
  return value;
};

const verifySignature = (
  rawBody: string,
  timestamp: string,
  signature: string,
  keys: ReadonlyArray<string>,
) => {
  if (keys.length === 0 || keys.length > 2) {
    throw new TelnyxWebhookError(
      500,
      "one or two active Telnyx public keys are required",
    );
  }
  const signed = Buffer.from(`${timestamp}|${rawBody}`);
  const signatureBytes = Buffer.from(signature, "base64");
  return keys.some((key) => {
    try {
      return verify(null, signed, key, signatureBytes);
    } catch {
      return false;
    }
  });
};

type Effects = Pick<
  CreateTelnyxWebhookProcessorOptions,
  "consentLedger" | "handler" | "resolveConsentScopes"
>;
async function applyEffects(
  options: Effects,
  event: TelnyxWebhookEvent,
  check?: () => Promise<void>,
  tenant?: string,
) {
  if (
    event.kind === "consent" &&
    event.action !== "help" &&
    options.consentLedger !== undefined
  ) {
    if (event.from === undefined || !E164.test(event.from.address))
      throw new TelnyxWebhookError(400, "consent sender must be E.164");
    const scopes = await options.resolveConsentScopes?.(event);
    if (scopes === undefined || scopes.length === 0)
      throw new TelnyxWebhookError(
        500,
        "consent scope resolver returned no programs",
      );
    for (const scope of scopes) {
      if (check && scope.tenant !== tenant)
        throw Error("Consent tenant mismatch");
      await check?.();
      const evidence = {
        at: event.occurredAt,
        idempotencyKey: `telnyx:${event.eventId}:${scope.programId}:${event.from.transport}`,
        source: "telnyx-opt-out",
      };
      const fullScope = {
        ...scope,
        recipient: event.from.address,
        transport: event.from.transport,
      };
      if (event.action === "grant")
        await options.consentLedger.grant(fullScope, evidence);
      else await options.consentLedger.revoke(fullScope, evidence);
    }
  }
  await check?.();
  await options.handler(event);
}
export const createTelnyxWebhookProcessor = (
  options: CreateTelnyxWebhookProcessorOptions,
) => ({
  process: async (input: {
    rawBody: string;
    signature: string | undefined;
    timestamp: string | undefined;
  }) => {
    input = structuredClone(input);
    assertDispatchBody(input.rawBody);
    const managed = dispatchInbox(options as DispatchIntake, "telnyx");
    if (input.signature === undefined || input.timestamp === undefined) {
      throw new TelnyxWebhookError(401, "missing Telnyx signature headers");
    }
    let envelope: TelnyxWebhookEnvelope;
    try {
      envelope = JSON.parse(input.rawBody) as TelnyxWebhookEnvelope;
    } catch {
      throw new TelnyxWebhookError(400, "invalid JSON body");
    }
    const organizationId = organizationOf(envelope);
    const account = await options.resolveAccount(organizationId);
    if (account === undefined || account.accountId !== organizationId) {
      throw new TelnyxWebhookError(401, "unknown Telnyx organization");
    }
    const timestampMs = Number(input.timestamp) * 1000;
    const now = options.now?.() ?? Date.now();
    if (
      !Number.isFinite(timestampMs) ||
      Math.abs(now - timestampMs) > (options.replayToleranceMs ?? 5 * 60_000)
    ) {
      throw new TelnyxWebhookError(401, "stale Telnyx webhook timestamp");
    }
    if (
      !verifySignature(
        input.rawBody,
        input.timestamp,
        input.signature,
        account.publicKeys,
      )
    ) {
      throw new TelnyxWebhookError(401, "invalid Telnyx webhook signature");
    }
    const profile = envelope.data?.payload?.messaging_profile_id;
    if (
      account.messagingProfileIds !== undefined &&
      (typeof profile !== "string" ||
        !account.messagingProfileIds.includes(profile))
    ) {
      throw new TelnyxWebhookError(
        403,
        "messaging profile is not bound to this endpoint",
      );
    }
    const event = normalize(envelope, organizationId);
    if (managed) {
      const [disposition] = await managed.admit(
        "telnyx",
        organizationId,
        [{ id: event.eventId, value: event }],
        options.inline === true
          ? (v: any, check: () => Promise<void>) =>
              applyEffects(options, v, check, managed.scope.tenant)
          : undefined,
      );
      return { disposition: disposition!, event };
    }
    await options.inbox!.purgeCompleted(
      Math.max(0, now - (options.retentionMs ?? 24 * 60 * 60_000)),
      { provider: "telnyx", streamId: organizationId },
    );
    const claim = await options.inbox!.accept({
      eventId: event.eventId,
      occurredAt: event.occurredAt,
      payload: event,
      provider: "telnyx",
      streamId: organizationId,
    });
    if (claim.token === undefined)
      return { disposition: claim.disposition, event };
    await deliverWebhookClaim(
      options.inbox!,
      { event: claim.event, token: claim.token },
      ({ payload }) => applyEffects(options, payload),
    );
    return { disposition: "processed" as const, event };
  },
});

export const drainTelnyxWebhookInbox = async (
  options: Effects &
    Pick<
      CreateTelnyxWebhookProcessorOptions,
      "inbox" | "managed" | "synthetic"
    > & { streamId?: string },
) => {
  const managed = dispatchInbox(options as DispatchIntake, "telnyx");
  if (managed)
    return managed.drain(
      "telnyx",
      (v, check) => applyEffects(options, v, check, managed.scope.tenant),
      undefined,
    );
  return drainWebhookInbox({
    provider: "telnyx",
    ...(options.streamId === undefined ? {} : { streamId: options.streamId }),
    handler: ({ payload }) => applyEffects(options, payload),
    store: options.inbox!,
  });
};

export const createTelnyxWebhookHandler = (
  options: CreateTelnyxWebhookProcessorOptions,
) => {
  const processor = createTelnyxWebhookProcessor(options);
  return async (request: Request) => {
    try {
      const result = await processor.process({
        rawBody: await readDispatchBody(request),
        signature: request.headers.get("telnyx-signature-ed25519") ?? undefined,
        timestamp: request.headers.get("telnyx-timestamp") ?? undefined,
      });
      return new Response(JSON.stringify({ disposition: result.disposition }), {
        headers: { "content-type": "application/json" },
        status: 200,
      });
    } catch (error) {
      const status = error instanceof TelnyxWebhookError ? error.status : 500;
      return new Response(
        JSON.stringify({
          error: "Webhook processing rejected",
        }),
        {
          headers: { "content-type": "application/json" },
          status,
        },
      );
    }
  };
};
