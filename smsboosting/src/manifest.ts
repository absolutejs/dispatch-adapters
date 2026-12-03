import { defineImplementation, defineManifest } from "@absolutejs/manifest";
import { Type } from "@sinclair/typebox";
import type { CreateSmsBoostingAdapterOptions } from "./index";

export const manifest = defineManifest<CreateSmsBoostingAdapterOptions>()({
  contract: 2,
  identity: {
    accent: "#FF5A1F",
    category: "messaging",
    description: "Send SMS through SMSBoosting and receive delivery reports.",
    docsUrl:
      "https://github.com/absolutejs/dispatch-adapters/tree/main/smsboosting",
    name: "@absolutejs/dispatch-smsboosting",
    tagline: "Send SMS with SMSBoosting.",
  },
  implements: [
    defineImplementation<CreateSmsBoostingAdapterOptions>()({
      contract: "dispatch/messaging-adapter",
      factory: "createSmsBoostingAdapter",
      from: "@absolutejs/dispatch-smsboosting",
      requires: {
        env: [
          {
            description: "SMSBoosting account-specific API hostname",
            key: "SMSBOOSTING_BASE_URL",
            secret: false,
          },
          {
            key: "SMSBOOSTING_ACCOUNT",
            secret: true,
            description: "SMSBoosting gateway account",
          },
          {
            description: "SMSBoosting gateway password",
            key: "SMSBOOSTING_PASSWORD",
            secret: true,
          },
        ],
        peers: [],
      },
      settings: Type.Object({
        defaultSender: Type.Optional(Type.String()),
      }),
      title: "SMSBoosting Messages API",
      wiring: {
        code: "createSmsBoostingAdapter({ baseUrl: process.env.SMSBOOSTING_BASE_URL, account: process.env.SMSBOOSTING_ACCOUNT, password: process.env.SMSBOOSTING_PASSWORD, ...${settings} })",
        imports: [
          {
            from: "@absolutejs/dispatch-smsboosting",
            names: ["createSmsBoostingAdapter"],
          },
        ],
      },
    }),
  ],
  settings: Type.Object({}),
  wiring: [],
});
