# @absolutejs/dispatch-sinch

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

Production Sinch Conversation API messaging for `@absolutejs/dispatch`.

## Install

```sh
bun add @absolutejs/dispatch-sinch @sinch/sdk-core
```

This package uses real npm releases and has no install-time lifecycle hooks,
local file dependencies, or overrides.

## What it covers

- SMS, MMS, RCS, WhatsApp, Viber Business, Messenger, Instagram, Telegram,
  KakaoTalk, LINE, and WeChat through the recommended Conversation API
- Ordered `channel_priority_order` fallback with one generic message safely
  transcoded by Sinch
- Text, one-media, omnichannel template, portable card/action, and guarded
  `extensions.sinch` content
- Atomic provider/project/tenant-scoped idempotency and indeterminate-outcome
  handling through `@absolutejs/reliability`
- HmacSHA256 verification over the exact raw callback body, nonce, and
  timestamp, with replay bounds and one-secret rotation
- Fast durable webhook intake followed by an out-of-band recovery drain,
  stable provider-retry deduplication, delivery/inbound/choice event
  normalization, provider opt events, WhatsApp marketing preferences, and
  explicit SMS STOP/START/HELP parsing
- Live app/channel/webhook readiness, asynchronous channel capability lookup,
  multi-project tenant routing, E.164 and WhatsApp business-scoped recipient
  identities, a concrete OAuth registration client, 10DLC
  brand/campaign/number workflows, and toll-free verification

The standalone Sinch SMS API is intentionally not used because Sinch marks it
end-of-sale for new integrations.

## Minimal sending

```ts
import { createDispatcher } from "@absolutejs/dispatch";
import { createSinchAdapter } from "@absolutejs/dispatch-sinch";
import { SinchClient } from "@sinch/sdk-core";

const client = new SinchClient({
  conversationRegion: "us",
  keyId: process.env.SINCH_KEY_ID!,
  keySecret: process.env.SINCH_KEY_SECRET!,
  projectId: process.env.SINCH_PROJECT_ID!,
});

const messaging = createSinchAdapter({
  appId: process.env.SINCH_APP_ID!,
  client,
  projectId: process.env.SINCH_PROJECT_ID!,
});

const dispatch = createDispatcher({ protection, messaging });
await dispatch.messaging({
  content: { kind: "text", text: "Production latency is elevated." },
  fallbacks: [{ transport: "sms" }],
  idempotencyKey: "incident-42:recipient-7",
  to: { address: "+12025550100", transport: "rcs" },
});
```

Dispatch records every protected send, so an `idempotencyStore` is optional. Use
a durable webhook inbox for callbacks. `createSinchWebhookHandler` requires a
trusted route-to-account resolver so the correct secret is selected before
the raw body is parsed. Configure that URL as a registered Conversation API
webhook in Sinch; the adapter intentionally does not emit a per-message
`callback_url`, because override callbacks use a separate signing-secret
contract.

The HTTP handler authenticates and durably stores each callback, then returns
`202` without waiting for application code. Run `drainSinchWebhookInbox()` in a
worker with the same durable inbox, consent ledger, scope resolver, and event
handler. Consent writes and application effects share the same retry path, so
a temporary ledger failure cannot complete a STOP event prematurely.

## Compliance boundary

`createSinchRegistrationClient()` uses short-lived OAuth credentials against
Sinch's US Registration API and Numbers API. Pass it to
`createSinchRegistrationManager()` to submit and inspect 10DLC brands and
campaigns, qualify use cases, preserve the number's SMS service plan while
linking an approved campaign, and submit toll-free verification evidence.

```ts
import {
  createSinchRegistrationClient,
  createSinchRegistrationManager,
} from "@absolutejs/dispatch-sinch";

const registrations = createSinchRegistrationManager(
  createSinchRegistrationClient({
    keyId: process.env.SINCH_KEY_ID!,
    keySecret: process.env.SINCH_KEY_SECRET!,
  }),
  process.env.SINCH_PROJECT_ID!,
);
```

These are operational workflows, not legal certification. Your application
remains responsible for consent evidence, privacy/terms, quiet hours, opt-out
testing, and carrier-specific program rules.

## Health

Sending is watched by `@absolutejs/dispatch/health` (`dispatch_messaging`).
The adapter tells it what each failure means: an error the Sinch SDK raises
for a request is rethrown as a `SinchApiError` that keeps `statusCode` and the
decoded `data` (the original is its `cause`) and adds `dispatchFailure`:

- `UNAUTHENTICATED`, `PERMISSION_DENIED`, any 401 or 403, or the SDK's
  "did not return an access_token": `credentials` (fails at once).
- `RESOURCE_EXHAUSTED` or 429: `busy`. `UNAVAILABLE`, `INTERNAL`,
  `DEADLINE_EXCEEDED` or any 5xx: `down`. A balance message or 402: `allowance`.
- An error naming the recipient (invalid number, unknown contact or channel
  identity, opted out): `person`, never counted. Any other 400: `refused`.
- A send already in flight, or an idempotency key reused with another payload,
  is a decision about that send and never counted.

What sending can't see is the Sinch setup itself. If the webhook is removed,
loses its signing secret or a trigger, or a channel credential stops being
active, sends may still go out but receipts, replies and opt-outs stop
arriving. `@absolutejs/dispatch-sinch/health` checks that:

```ts
import { createSinchReadinessHealthCheck } from "@absolutejs/dispatch-sinch/health";

createHealthChecker({
  checks: [
    createSinchReadinessHealthCheck({
      appId,
      client: sinch,
      requiredTransports: ["sms", "whatsapp"],
      webhookUrl: "https://app.example/sinch",
    }),
  ],
});
```

`sinch_readiness` uses the live part of `inspectSinchMessagingReadiness`
(application binding, channel credentials, webhook binding, triggers, signing
and, when asked, capability callbacks), leaving out the launch attestations. It
asks Sinch at most once per `cacheMs` (default 10 min; a failed read is retried
after 1 min). Refused credentials fail; a Sinch that can't be read only warns.
`@absolutejs/health` is an optional peer dependency, needed only for this entry
point.

Webhook events go through the `@absolutejs/reliability` inbox and idempotent
sends through its operation store, both watched there (`reliability_store`,
`reliability_handlers`, `reliability_backlog`, `reliability_operations`,
`reliability_review`). Forged or malformed webhooks are refusals and never
counted. Registration client calls return their errors to the caller. Needs
`@absolutejs/dispatch` 0.10.4 or later to read `dispatchFailure`.

## License

Apache-2.0

## Dispatch 0.10 migration

Stop all 0.1 workers, apply WEBHOOK_INBOX_POSTGRES_MIGRATION_0_2 once in a transaction and review unfinished deliveries. Use Reliability 0.2 stores. Drain only trusted streams and reconcile every effect before replay.

### Protected callback migration

Stop legacy writers and inventory historical events before enabling this version. Install Dispatch 0.11.1 and DISPATCH_INBOX_SCHEMA_SQL. Use createPostgresDispatchInbox with one immutable provider, tenant, verified account and stream, transactional runner, protected codec, live authorize and independent verifyReview callbacks. Pass the resulting object as managed to both intake and drain. Use independent streams for separate accounts. Bind Sinch streams to application IDs. AWS and Infobip verification must return the authenticated account identifier. Restrict synthetic mode and old memory stores to isolated offline fixtures.

Acknowledge after durable admission. Set inline to true for post-commit execution through the same guarded worker. Investigate pending attempts with the original tenant and account. Confirm verified effects or verify no effect including consent changes before audited release. Do not replay uncertain events or treat provider acceptance as delivery.
