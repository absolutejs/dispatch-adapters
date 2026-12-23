# @absolutejs/dispatch-vonage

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

Production Vonage Messages API adapter for `@absolutejs/dispatch`. It supports
SMS, MMS, RCS, WhatsApp, Viber, and Facebook Messenger; ordered provider-native
failover; signed durable webhooks; consent ingestion; tenant routing; readiness;
and 10DLC inspection.

## Install

```sh
bun add @absolutejs/dispatch@^0.14 @absolutejs/dispatch-vonage @vonage/server-sdk
bun add @absolutejs/compliance@^0.14 # when enforcing program consent
```

These are normal npm releases. No overrides, file dependencies, prepare, or
prepack hooks are required.

## Send with failover

```ts
import { createDispatcher } from "@absolutejs/dispatch";
import {
  createPostgresIdempotentOperationStore,
  createPostgresTransactionRunner,
  createVonageAdapter,
} from "@absolutejs/dispatch-vonage";
import { Vonage } from "@vonage/server-sdk";

const client = new Vonage({
  applicationId: process.env.VONAGE_APPLICATION_ID!,
  privateKey: process.env.VONAGE_PRIVATE_KEY!,
});
const runner = createPostgresTransactionRunner(postgresPool);
const messaging = createVonageAdapter({
  apiKey: process.env.VONAGE_API_KEY!,
  applicationId: process.env.VONAGE_APPLICATION_ID!,
  client,
  defaultFrom: {
    rcs: process.env.VONAGE_RCS_SENDER!,
    sms: process.env.VONAGE_SMS_SENDER!,
  },
  idempotencyStore: createPostgresIdempotentOperationStore(runner),
  webhookUrl: "https://app.example.com/webhooks/vonage/messages",
});

const dispatch = createDispatcher({ protection, messaging });
await dispatch.messaging({
  content: {
    actions: [{ kind: "reply", label: "Acknowledge", payload: "ack:42" }],
    kind: "rich",
    mediaUrl: "https://cdn.example.com/incidents/42.png",
    text: "Database latency is elevated.",
    title: "Production incident",
  },
  consent: { programId: "pro-alerts", purpose: "incident-alerts" },
  fallbacks: [
    {
      content: { kind: "text", text: "Database latency is elevated." },
      transport: "sms",
    },
  ],
  idempotencyKey: "incident-42:recipient-7",
  tenant: "tenant-a",
  to: { address: "+12025550100", transport: "rcs" },
});
```

`extensions.vonage` accepts channel-specific message content such as an RCS
carousel while protecting routing, sender, recipient, and failover fields from
override.

## Signed durable webhooks

```ts
import {
  createPostgresWebhookInboxStore,
  createVonageWebhookHandler,
} from "@absolutejs/dispatch-vonage";

const webhook = createVonageWebhookHandler({
  consentLedger,
  handler: (event) => lifecycle.record(event),
  inbox: createPostgresWebhookInboxStore(runner),
  resolveAccount: (apiKey) => webhookAccount(apiKey),
  resolveConsentScopes: (event) => programsForNumber(event.from!.address),
});

app.post("/webhooks/vonage/messages", ({ request }) => webhook(request));
```

The handler requires an HS256 Bearer JWT, validates issuer, API key,
application binding, issuance time, signature rotation, and the SHA-256 hash of
the exact raw request body before parsing. Normalized events include typed
content/endpoints, fallback attempt position, price/currency, SMS segments,
network code, provider errors, and delivery/read state. Completed inbox rows
default to 24-hour retention; pending work remains recoverable.

## Operational boundaries

- Native scheduling is intentionally rejected; enqueue the Dispatch call so
  consent is re-evaluated immediately before delivery.
- `inspectVonageMessagingReadiness()` checks the live application webhooks plus
  durable inbox, signature, consent, opt-out, and carrier assertions.
- `createVonageRegistrationManager()` registers and inspects 10DLC brands and
  campaigns, then links approved sending numbers
- `createVonageRcsCapabilityManager()` checks device reachability and supported
  RCS features before choosing rich content or a fallback
- `createVonageMessageController()` revokes supported outbound RCS messages and
  marks inbound WhatsApp messages read
  and number linkage through a narrow API client.
- OTP/Verify, number intelligence, support conversations, and campaigns remain
  separate product boundaries rather than being hidden inside Dispatch.

## Health

Sending is watched by `@absolutejs/dispatch/health` (`dispatch_messaging`).
The adapter tells it what each failure means by adding `dispatchFailure` to the
SDK's error (rethrown as it is), read from Vonage's problem document (title and
detail), then the status:

- Throttled or 429: `busy`. Low balance, insufficient funds, quota exceeded or
  402: `allowance` (fails at once).
- Illegal or invalid sender: `sender` (fails at once).
- An invalid or missing number, unroutable or unreachable destination, barred
  number or opted-out recipient: `person`, never counted.
- 401/403: `credentials`. 5xx: `down`. Any other 4xx: `refused`.
- A send already in flight, or a key reused with another payload, is never
  counted.

What sending can't see is the application's webhook setup: if a webhook URL
changes, sends still go out but receipts, replies and opt-outs stop arriving.
`@absolutejs/dispatch-vonage/health` checks that:

```ts
import { createVonageReadinessHealthCheck } from "@absolutejs/dispatch-vonage/health";

createHealthChecker({
  checks: [
    createVonageReadinessHealthCheck({
      applicationId,
      client: vonage,
      inboundWebhookUrl: "https://app.example.com/webhooks/vonage/inbound",
      statusWebhookUrl: "https://app.example.com/webhooks/vonage/status",
    }),
  ],
});
```

`vonage_readiness` uses the live part of `inspectVonageMessagingReadiness`
(application binding, Messages v1, inbound and status webhooks), leaving out
the launch attestations. It asks Vonage at most once per `cacheMs` (default 10
min; a failed read is retried after 1 min). Refused credentials fail; a Vonage
that can't be read only warns. `@absolutejs/health` is an optional peer
dependency, needed only for this entry point.

Webhook events go through the `@absolutejs/reliability` inbox and idempotent
sends through its operation store, both watched there. Forged webhooks are
refusals and never counted. Needs `@absolutejs/dispatch` 0.10.4 or later to
read `dispatchFailure`.

## License

[Apache-2.0](./LICENSE)

## Dispatch 0.10 migration

Stop all 0.1 workers, apply WEBHOOK_INBOX_POSTGRES_MIGRATION_0_2 once in a transaction and review unfinished deliveries. Use Reliability 0.2 stores. Drain only trusted streams and reconcile every effect before replay. Configure the same consent ledger, resolver and handler for direct delivery and reviewed replay.

### Protected callback migration

Stop legacy writers and inventory historical events before enabling this version. Install Dispatch 0.11.1 and DISPATCH_INBOX_SCHEMA_SQL. Use createPostgresDispatchInbox with one immutable provider, tenant, verified account and stream, transactional runner, protected codec, live authorize and independent verifyReview callbacks. Pass the resulting object as managed to both intake and drain. Use independent streams for separate accounts. Bind Sinch streams to application IDs. AWS and Infobip verification must return the authenticated account identifier. Restrict synthetic mode and old memory stores to isolated offline fixtures.

Acknowledge after durable admission. Set inline to true for post-commit execution through the same guarded worker. Investigate pending attempts with the original tenant and account. Confirm verified effects or verify no effect including consent changes before audited release. Do not replay uncertain events or treat provider acceptance as delivery.
