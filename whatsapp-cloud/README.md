# @absolutejs/dispatch-whatsapp-cloud

## Dispatch 0.14 migration

Live routes require verified recipient preferences bound to the original operation
before enqueue. Quarantine old jobs. Recheck permissions for each device, phone
number and email address. Use a fresh key after any preference change. Examples
below involving provider schedules, transport fallback, low-level sends or topic
audiences are for offline fixtures only. Use explicit destinations and host queues.
For consent webhooks persist authenticated STOP through recordStop before
acknowledgement. START is evidence for separate clearance. Never grant on START.

## Breaking migration

Stop writers, inventory and quarantine old keys. Supply protected Dispatch 0.14 grants and a fresh reviewed cutover prefix. Use createDispatcher or createPushLifecycle. Disable SDK retries and redirects and attest the route configuration per attempt. See [Dispatch protection](https://github.com/absolutejs/dispatch#breaking-migration-to-011). Standalone send examples below illustrate payloads only. In production use a single shared copy of Dispatch and a host-approved route with protected results.

Send WhatsApp Business text messages and approved templates using Meta's Cloud API.

```ts
import { createDispatcher } from "@absolutejs/dispatch";
import { createWhatsAppCloudAdapter } from "@absolutejs/dispatch-whatsapp-cloud";

const dispatcher = createDispatcher({
  protection,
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

## Health

Sending is watched by `@absolutejs/dispatch/health` (`dispatch_messaging`), so
this adapter has no checks of its own. A refused send throws
`WhatsAppCloudError` (same message as before, plus `status`, Meta's `code` and
`dispatchFailure`), mapped by `WHATSAPP_CLOUD_FAILURES`:

- `190` (expired token), `10`, `200`–`299`, `131005`, `131031`: `credentials`
  (fails at once). `131042` (payment problem): `allowance`.
- `368`, `131045`, `131048`, `133010` (number blocked or not registered):
  `sender`.
- `4`, `80007`, `130429`, `131056`: `busy`. `1`, `2`, `131000`, `131016`: `down`.
- `131026` (recipient can't receive it), `131049`: `person`, never counted.
- `131047` (outside the 24-hour window), template errors (`132xxx`), invalid
  parameters and media errors: `refused`.

Webhooks are decoded in the request; a forged one throws and is never counted.
Needs `@absolutejs/dispatch` 0.10.4 or later to read `dispatchFailure`.
