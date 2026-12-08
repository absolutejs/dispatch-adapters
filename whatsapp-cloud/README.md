# @absolutejs/dispatch-whatsapp-cloud

Send WhatsApp Business text messages and approved templates using Meta's Cloud API.

```ts
import { createDispatcher } from "@absolutejs/dispatch";
import { createWhatsAppCloudAdapter } from "@absolutejs/dispatch-whatsapp-cloud";

const dispatcher = createDispatcher({
  messaging: createWhatsAppCloudAdapter({
    accessToken: process.env.WHATSAPP_ACCESS_TOKEN!,
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID!,
    graphVersion: "v27.0",
    templateLanguage: "en_US",
  }),
});
await dispatcher.messaging({
  to: { transport: "whatsapp", address: "+15555550123" },
  content: { kind: "template", id: "hello_world" },
});
```

Supply an access token with WhatsApp Business messaging permission for the configured business phone number ID. The host handles customer onboarding, consent, template approval and service-window eligibility. Templates support positional body text parameters via variables keyed from "1". Free-form replies use text content.

## Receiving events

Subscribe the Meta app to the WhatsApp Business Account's messages field. For GET verification, pass the query parameters and configured verification token to verifyWhatsAppChallenge and return the challenge as plain text on success, or HTTP 403 for null. For POST, pass the original request body bytes, X-Hub-Signature-256 header, Meta app secret, and configured phone number ID to decodeWhatsAppWebhook. Reject invalid signatures. The decoder emits incoming text and delivery status events for that phone number and skips other message types. Persist the results before acknowledging, and deduplicate retries using provider and eventId. Sending has no automatic retries or idempotency guarantee. Personal-account history is outside this adapter's scope.
