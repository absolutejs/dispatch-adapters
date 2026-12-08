import type { MessagingAdapter, MessagingContent } from "@absolutejs/dispatch";
export { verifyWhatsAppChallenge, decodeWhatsAppWebhook } from "./webhook";

export type WhatsAppCloudOptions = {
  accessToken: string;
  phoneNumberId: string;
  graphVersion: string;
  templateLanguage?: string;
  fetch?: typeof globalThis.fetch;
};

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
        message.sendAt ||
        message.fallbacks?.length ||
        message.privacy ||
        message.idempotencyKey
      )
        throw new Error(
          "Scheduling, fallback routes, retention controls and idempotency keys are unsupported",
        );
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
        const code = error?.error?.code;
        throw new Error(
          `WhatsApp send failed (HTTP ${response.status}${typeof code === "number" ? ", Meta code " + code : ""})`,
        );
      }
      const id = (await response.json()).messages?.[0]?.id;
      if (typeof id !== "string" || !id)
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
