import { recheckDispatchPermit } from "@absolutejs/dispatch";
import { consumeDispatchPermit } from "@absolutejs/dispatch";
import type {
  MessagingAdapter,
  MessagingDispatchResult,
  MessagingMessage,
} from "@absolutejs/dispatch";
import {
  fingerprintPayload,
  type IdempotentOperationStore,
} from "@absolutejs/reliability";
import {
  createSmsBoostingClient,
  SmsBoostingApiError,
  type SmsBoostingConnection,
} from "./client";
export * from "./client";
export * from "./reports";

export type SmsBoostingOutcome =
  | { result: MessagingDispatchResult }
  | { declined: number };
export type CreateSmsBoostingAdapterOptions = SmsBoostingConnection & {
  defaultSender?: string;
  /** Time zone configured on the gateway for native scheduled submissions. */
  schedulingTimeZone?: string;
  idempotencyStore?: IdempotentOperationStore<SmsBoostingOutcome>;
};

function sendTime(value: string, zone: string) {
  if (!/(Z|[+-]\d\d:\d\d)$/i.test(value))
    throw new Error("sendAt requires an explicit UTC offset");
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()))
    throw new Error("Invalid sendAt timestamp");
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return ["year", "month", "day", "hour", "minute", "second"]
    .map((type) => parts.find((part) => part.type === type)!.value)
    .join("");
}

export function createSmsBoostingAdapter(
  options: CreateSmsBoostingAdapterOptions,
): MessagingAdapter & { isFailoverEligible(error: unknown): boolean } {
  const client = createSmsBoostingClient(options);
  return {
    name: "smsboosting",
    isFailoverEligible: (error) =>
      error instanceof SmsBoostingApiError &&
      error.operation === "sendsms" &&
      error.status === -10,
    capabilities: {
      readiness: {
        inspect: async () => {
          const { balance, gift } = await client.getBalance();
          const ready = Number(balance) > 0 || Number(gift) > 0;
          return {
            ready,
            checks: [
              {
                id: "account-balance",
                status: ready ? "pass" : "fail",
                detail: ready ? "Account has credit" : "Account has no credit",
              },
            ],
          };
        },
      },
    },
    async send(message: MessagingMessage) {
      const permit = consumeDispatchPermit(message, "smsboosting");
      if (
        message.to.transport !== "sms" ||
        !/^\+[1-9]\d{1,14}$/.test(message.to.address) ||
        message.content.kind !== "text" ||
        !message.content.text.length ||
        message.content.text.length > 1024
      )
        throw new Error(
          "SMSBoosting requires one E.164 SMS recipient and 1–1024 characters of text",
        );
      if (
        message.fallbacks?.length ||
        message.privacy ||
        (message.from && message.from.transport !== "sms")
      )
        throw new Error(
          "SMSBoosting cannot honor the requested fallback, privacy or sender settings",
        );
      if (
        message.sendAt !== undefined &&
        (!options.schedulingTimeZone || message.consent)
      )
        throw new Error(
          "Native scheduling requires a gateway time zone and an unscoped message",
        );
      const sender = message.from?.address ?? options.defaultSender;
      const payload = {
        numbers: message.to.address.slice(1),
        content: message.content.text,
        ...(sender ? { sender } : {}),
        ...(message.sendAt !== undefined
          ? { sendtime: sendTime(message.sendAt, options.schedulingTimeZone!) }
          : {}),
      };
      const submit = async (): Promise<MessagingDispatchResult> => {
        if (message.sendAt && Date.parse(message.sendAt) <= Date.now())
          throw new Error("sendAt must be in the future");
        await recheckDispatchPermit(permit);
        const id = await client.send(payload);
        return {
          id,
          provider: "smsboosting",
          at: Date.now(),
          delivery: {
            actualTransport: "sms",
            requestedTransport: "sms",
            attempts: [
              {
                route: "primary",
                transport: "sms",
                actualTransport: "sms",
                providerMessageId: id,
                status: message.sendAt ? "scheduled" : "accepted",
              },
            ],
          },
        };
      };
      if (message.idempotencyKey === undefined) return submit();
      const store = options.idempotencyStore;
      if (!store)
        throw new Error("Keyed SMSBoosting sends require an idempotency store");
      const claim = await store.begin({
        scope: {
          namespace: "dispatch.send",
          provider: "smsboosting",
          account: options.account,
          tenant: message.tenant,
          key: message.idempotencyKey,
        },
        fingerprint: await fingerprintPayload({
          baseUrl: options.baseUrl,
          payload,
        }),
        leaseMs: 60_000,
      });
      if (claim.disposition === "completed") {
        if ("declined" in claim.result)
          throw new SmsBoostingApiError("sendsms", claim.result.declined);
        return claim.result.result;
      }
      if (claim.disposition !== "claimed")
        throw new Error("SMSBoosting operation is " + claim.disposition);
      await store.markExecuting(claim.operationId, claim.token);
      try {
        const result = await submit();
        await store.complete(claim.operationId, claim.token, { result });
        return result;
      } catch (error) {
        if (error instanceof SmsBoostingApiError && error.status === -10)
          await store.complete(claim.operationId, claim.token, {
            declined: error.status,
          });
        else
          await store
            .markIndeterminate(claim.operationId, claim.token)
            .catch(() => undefined);
        throw error;
      }
    },
  };
}

export { WEBHOOK_INBOX_POSTGRES_MIGRATION_0_2 } from "@absolutejs/reliability";
