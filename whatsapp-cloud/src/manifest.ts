import { defineImplementation, defineManifest } from "@absolutejs/manifest";
import { Type } from "@sinclair/typebox";
import type { WhatsAppCloudOptions } from "./index";

export const manifest = defineManifest<WhatsAppCloudOptions>()({
  contract: 2,
  identity: {
    accent: "#15803D",
    category: "messaging",
    description:
      "Send WhatsApp Business messages directly through Meta and decode signed webhook events.",
    docsUrl:
      "https://github.com/absolutejs/dispatch-adapters/tree/main/whatsapp-cloud",
    name: "@absolutejs/dispatch-whatsapp-cloud",
    tagline: "Direct WhatsApp Business messaging.",
  },
  implements: [
    defineImplementation<WhatsAppCloudOptions>()({
      contract: "dispatch/messaging-adapter",
      factory: "createWhatsAppCloudAdapter",
      from: "@absolutejs/dispatch-whatsapp-cloud",
      requires: {
        env: [
          {
            description: "WhatsApp Business messaging access token",
            key: "WHATSAPP_ACCESS_TOKEN",
            secret: true,
          },
        ],
        peers: [],
      },
      settings: Type.Object({
        phoneNumberId: Type.String(),
        graphVersion: Type.String(),
        templateLanguage: Type.Optional(Type.String()),
      }),
      title: "Meta WhatsApp Cloud API",
      wiring: {
        code: "createWhatsAppCloudAdapter({ accessToken: process.env.WHATSAPP_ACCESS_TOKEN, ...${settings} })",
        imports: [
          {
            from: "@absolutejs/dispatch-whatsapp-cloud",
            names: ["createWhatsAppCloudAdapter"],
          },
        ],
      },
    }),
  ],
  settings: Type.Object({}),
  wiring: [],
});
