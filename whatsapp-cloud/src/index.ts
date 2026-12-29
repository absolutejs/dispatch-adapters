import { recheckDispatchPermit } from "@absolutejs/dispatch";
import { consumeDispatchPermit } from "@absolutejs/dispatch";
import type { MessagingAdapter, MessagingContent } from "@absolutejs/dispatch";
export { verifyWhatsAppChallenge, decodeWhatsAppWebhook } from "./webhook";

export type WhatsAppCloudOptions = {
  accessToken: string;
  phoneNumberId: string;
  graphVersion: string;
  templateLanguage?: string;
  fetch?: typeof globalThis.fetch;
};

/** What a failure says about the app's setup, read by `@absolutejs/dispatch`
 *  health: `"person"` is the recipient's problem, never the app's. */
export type WhatsAppCloudFailure =
  | "allowance"
  | "busy"
  | "credentials"
  | "down"
  | "person"
  | "refused"
  | "sender";

/* Meta's Graph and Cloud API error codes. */
export const WHATSAPP_CLOUD_FAILURES: Readonly<
  Record<number, WhatsAppCloudFailure>
> = {
  1: "down", // unknown API error
  2: "down", // service temporarily unavailable
  4: "busy", // application rate limit
  10: "credentials", // permission denied
  100: "refused", // invalid parameter
  190: "credentials", // access token expired or invalid
  368: "sender", // temporarily blocked for policy violations
  80007: "busy", // WhatsApp Business account rate limit
  130429: "busy", // Cloud API throughput reached
  131000: "down", // something went wrong
  131005: "credentials", // access denied
  131008: "refused", // required parameter missing
  131009: "refused", // parameter value invalid
  131016: "down", // service unavailable
  131021: "refused", // recipient is the sender
  131026: "person", // recipient can't receive this message
  131031: "credentials", // business account locked
  131042: "allowance", // payment method problem
  131045: "sender", // phone number not registered (certificate)
  131047: "refused", // outside the 24-hour window: use a template
  131048: "sender", // spam rate limit on the number
  131049: "person", // not delivered, to protect the recipient's experience
  131051: "refused", // unsupported message type
  131052: "refused", // media download failed
  131053: "refused", // media upload failed
  131056: "busy", // too many messages to the same recipient
  133010: "sender", // phone number not registered
};

const metaFailure = (status: number, code: unknown): WhatsAppCloudFailure => {
  const known =
    typeof code === "number" ? WHATSAPP_CLOUD_FAILURES[code] : undefined;
  if (known) return known;
  if (typeof code === "number" && code >= 200 && code < 300)
    return "credentials"; // permission errors
  if (typeof code === "number" && code >= 132000 && code < 133000)
    return "refused"; // template problems
  if (status === 401 || status === 403) return "credentials";
  if (status === 429) return "busy";
  if (status >= 500) return "down";
  return "refused";
};

/** Meta refused a send. `code` is Meta's error code, when it gave one. */
export class WhatsAppCloudError extends Error {
  readonly status: number;
  readonly code: number | undefined;
  readonly dispatchFailure: WhatsAppCloudFailure;
  constructor(status: number, code: unknown) {
    super(
      `WhatsApp send failed (HTTP ${status}${typeof code === "number" ? ", Meta code " + code : ""})`,
    );
    this.name = "WhatsAppCloudError";
    this.status = status;
    this.code = typeof code === "number" ? code : undefined;
    this.dispatchFailure = metaFailure(status, code);
  }
}

function toPayload(content: MessagingContent, language?: string) {
  if (content.kind === "text")
    return { type: "text", text: { body: content.text } };
  if (content.kind !== "template")
    throw new Error("Expected a WhatsApp text or template message");
  if (!language)
    throw new Error("Set templateLanguage to the approved template locale");
  const variables = Object.entries(content.variables ?? {}).sort(
    ([a], [b]) => Number(a) - Number(b),
  );
  const parameters = variables.map(([key, text], i) => {
    if (key !== String(i + 1))
      throw new Error(
        "Use consecutive WhatsApp body parameter keys starting at 1",
      );
    return { type: "text", text };
  });
  return {
    type: "template",
    template: {
      name: content.id,
      language: { code: language },
      ...(parameters.length && { components: [{ type: "body", parameters }] }),
    },
  };
}

export function createWhatsAppCloudAdapter(
  options: WhatsAppCloudOptions,
): MessagingAdapter {
  if (
    !options.accessToken.trim() ||
    !/^\d+$/.test(options.phoneNumberId) ||
    !/^v\d+\.\d+$/.test(options.graphVersion)
  )
    throw new Error(
      "Expected accessToken, numeric phoneNumberId, and version such as v27.0",
    );
  const provider = "whatsapp-cloud";
  const url = `https://graph.facebook.com/${options.graphVersion}/${options.phoneNumberId}/messages`;
  return {
    name: provider,
    async send(message) {
      const permit = consumeDispatchPermit(message, "whatsapp-cloud");
      if (
        message.to.transport !== "whatsapp" ||
        (message.from &&
          (message.from.transport !== "whatsapp" ||
            message.from.address !== options.phoneNumberId))
      )
        throw new Error(
          "Expected WhatsApp transport and configured sender phone number ID",
        );
      if (
        message.sendAt !== undefined ||
        message.fallbacks?.length ||
        message.privacy ||
        (!permit && message.idempotencyKey)
      )
        throw new Error(
          "Scheduling, fallback routes, retention controls and idempotency keys are unsupported",
        );
      await recheckDispatchPermit(permit);
      const response = await (options.fetch ?? fetch)(url, {
        method: "POST",
        redirect: "error",
        headers: {
          authorization: `Bearer ${options.accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: message.to.address.replace(/^\+/, ""),
          ...toPayload(message.content, options.templateLanguage),
        }),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => undefined);
        throw new WhatsAppCloudError(response.status, error?.error?.code);
      }
      const id = (await response.json()).messages?.[0]?.id;
      if (typeof id !== "string" || !id.trim())
        throw new Error("WhatsApp response missing message ID");
      return {
        provider,
        id,
        at: Date.now(),
        delivery: {
          requestedTransport: "whatsapp",
          actualTransport: "whatsapp",
          attempts: [
            {
              route: "primary",
              transport: "whatsapp",
              status: "accepted",
              providerMessageId: id,
            },
          ],
        },
      };
    },
  };
}
