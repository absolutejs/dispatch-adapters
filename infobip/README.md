# @absolutejs/dispatch-infobip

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

Infobip Messages API adapter for AbsoluteJS Dispatch. It covers SMS, MMS, RCS, WhatsApp, Viber Business Messages and Bots, Apple Messages for Business, Instagram Direct, LINE, and Messenger through one transport.

The adapter can validate every request with Infobip before sending, maps portable content and actions, supports provider-native request extensions, provides authenticated durable webhook intake, and exposes 10DLC brand/campaign plus number resource-request operations.

```ts
import { createInfobipAdapter } from "@absolutejs/dispatch-infobip";

const messaging = createInfobipAdapter({
  apiKey: process.env.INFOBIP_API_KEY!,
  baseUrl: process.env.INFOBIP_BASE_URL!,
  defaultSenders: { sms: process.env.INFOBIP_SMS_SENDER! },
  deliveryWebhookUrl: "https://example.com/webhooks/infobip/delivery",
  validateBeforeSend: true,
});
```

Infobip channel onboarding and consent remain mandatory. Complete 10DLC brand/campaign registration for US long codes and use an authenticated webhook profile or gateway verifier for event ingestion.

## Dispatch 0.10 migration

Stop all 0.1 workers, apply WEBHOOK_INBOX_POSTGRES_MIGRATION_0_2 once in a transaction and review unfinished deliveries. Use Reliability 0.2 stores. Drain only trusted streams and reconcile every effect before replay. Set a stable streamId per account. Existing messages-api rows use the default stream.

## Health

Sending is watched by `@absolutejs/dispatch/health` (`dispatch_messaging`), so
this adapter has no checks of its own. It tells those checks what each failure
means through `dispatchFailure`:

- HTTP 401 or 403: `credentials` (fails at once). 402 or a "not enough
  credits" answer: `allowance` (fails at once). 429: `busy`. 5xx: `down`.
- A 400 that names the recipient (invalid or missing destination): `person`,
  never counted. A 400 that names the sender: `sender`. Any other 400: `refused`.
- A message Infobip answers for but puts in its REJECTED group now fails with
  `InfobipRejectedError` instead of reading as accepted. Its `reason` is
  Infobip's status name, mapped by `INFOBIP_REJECTIONS`:
  `REJECTED_NOT_ENOUGH_CREDITS` and `REJECTED_PREPAID_PACKAGE_EXPIRED` are
  `allowance`; `REJECTED_SENDER` and `REJECTED_SOURCE` are `sender`;
  `REJECTED_FLOODING_FILTER` is `busy`; destination, network, prefix and DND
  rejections are `person`.

Delivery and seen events go through the `@absolutejs/reliability` webhook
inbox, which is watched there (`reliability_handlers`, `reliability_backlog`,
`reliability_review`). Needs `@absolutejs/dispatch` 0.10.4 or later to read
`dispatchFailure`.

### Protected callback migration

Stop legacy writers and inventory historical events before enabling this version. Install Dispatch 0.11.1 and DISPATCH_INBOX_SCHEMA_SQL. Use createPostgresDispatchInbox with one immutable provider, tenant, verified account and stream, transactional runner, protected codec, live authorize and independent verifyReview callbacks. Pass the resulting object as managed to both intake and drain. Use independent streams for separate accounts. Bind Sinch streams to application IDs. AWS and Infobip verification must return the authenticated account identifier. Restrict synthetic mode and old memory stores to isolated offline fixtures.

Acknowledge after durable admission. Set inline to true for post-commit execution through the same guarded worker. Investigate pending attempts with the original tenant and account. Confirm verified effects or verify no effect including consent changes before audited release. Do not replay uncertain events or treat provider acceptance as delivery.
