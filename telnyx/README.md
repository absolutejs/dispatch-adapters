# @absolutejs/dispatch-telnyx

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

Production Telnyx SMS, MMS, and direct rich RCS for
`@absolutejs/dispatch`. The package includes multi-account routing, atomic
idempotency, Ed25519-signed webhook processing, durable inbox recovery,
consent ingestion, scheduling cancellation, RCS capability checks, carrier
registration helpers, and readiness diagnostics.

## Install

```sh
bun add @absolutejs/dispatch@^0.14 @absolutejs/dispatch-telnyx telnyx
bun add @absolutejs/compliance@^0.14 # when enforcing program consent
```

All dependencies above are normal npm releases. No file overrides or package
prepare/prepack hooks are required.

## Send SMS, MMS, and RCS

```ts
import { createDispatcher } from "@absolutejs/dispatch";
import {
  createPostgresIdempotentOperationStore,
  createPostgresTransactionRunner,
  createTelnyxAdapter,
} from "@absolutejs/dispatch-telnyx";
import { Telnyx } from "telnyx";

const client = new Telnyx({ apiKey: process.env.TELNYX_API_KEY! });
const runner = createPostgresTransactionRunner(postgresPool);

const dispatcher = createDispatcher({
  protection,
  messaging: createTelnyxAdapter({
    accountId: process.env.TELNYX_ORGANIZATION_ID!,
    client,
    idempotencyStore: createPostgresIdempotentOperationStore(runner),
    messagingProfileId: process.env.TELNYX_MESSAGING_PROFILE_ID!,
    rcsAgentId: process.env.TELNYX_RCS_AGENT_ID,
    webhookFailoverUrl: "https://failover.example.com/webhooks/telnyx",
    webhookUrl: "https://app.example.com/webhooks/telnyx",
  }),
});

await dispatcher.messaging({
  content: { kind: "text", text: "Production database latency is elevated." },
  consent: { programId: "pro-alerts", purpose: "incident-alerts" },
  idempotencyKey: "incident-42:recipient-7",
  tenant: "tenant-a",
  to: { address: "+12025550100", transport: "sms" },
});
```

RCS can use portable rich cards and an explicit fallback route. The compliance
policy derives both `rcs` and `sms` consent checks from these routes:

```ts
await dispatcher.messaging({
  content: {
    actions: [
      {
        kind: "url",
        label: "Open incident",
        url: "https://app.example.com/incidents/42",
      },
    ],
    kind: "rich",
    mediaUrl: "https://cdn.example.com/incident.png",
    text: "Production database latency is elevated.",
    title: "Incident 42",
  },
  consent: { programId: "pro-alerts", purpose: "incident-alerts" },
  fallbacks: [
    {
      content: {
        kind: "text",
        text: "Incident 42: https://app.example.com/incidents/42",
      },
      from: { address: "+12025550199", transport: "sms" },
      transport: "sms",
    },
  ],
  to: { address: "+12025550100", transport: "rcs" },
});
```

Use `checkTelnyxRcsCapabilities()` when product behavior should differ before
sending. Telnyx still performs delivery fallback when one is declared.

## Reliability and webhooks

Apply `IDEMPOTENT_OPERATION_POSTGRES_SCHEMA` and
`WEBHOOK_INBOX_POSTGRES_SCHEMA`, then use a checked-out transaction runner.
Idempotency is scoped by provider, organization, tenant, namespace, and key;
payload reuse conflicts, fencing prevents stale completion, and ambiguous
provider calls become indeterminate instead of being retried automatically.

```ts
import {
  createPostgresWebhookInboxStore,
  createTelnyxWebhookHandler,
} from "@absolutejs/dispatch-telnyx";

const handler = createTelnyxWebhookHandler({
  consentLedger,
  handler: processNormalizedEvent,
  inbox: createPostgresWebhookInboxStore(runner),
  resolveAccount: (organizationId) => accountConfiguration(organizationId),
  resolveConsentScopes: (event) => programsForNumber(event.from!.address),
});
```

`resolveAccount()` returns one or two active Ed25519 public keys for safe key
rotation and an optional Messaging Profile allowlist. Verification covers the
raw body and timestamp before parsing or processing. Events are normalized with
provider event id, occurrence time, typed endpoints and content, normalized
interaction, provider status, transport, and delivery errors. Completed inbox rows default to a 24-hour
purge window when the processor runs; applications should also run a scheduled
purge and their legal-hold policy.

## Scheduling, registration, and readiness

Native scheduling is opt-in, limited to SMS/MMS from five minutes to five days,
and prohibited for consent-scoped messages. Prefer an Absolute queue that
re-evaluates consent immediately before delivery. Use
`createTelnyxScheduledMessageManager()` to inspect or cancel native schedules.

`createTelnyxComplianceManager()` validates privacy/terms, opt-in evidence,
current business-registration fields, and exposes explicit `a2p` and
`toll-free` inspections with rejection diagnostics. It does not certify legal
compliance. `inspectTelnyxMessagingReadiness()` checks the live Messaging
Profile/webhook binding plus operator assertions for consent, durable storage,
opt-out testing, carrier registration, and RCS approval.

## Health

Sending is watched by `@absolutejs/dispatch/health` (`dispatch_messaging`).
The adapter tells it what each failure means by adding `dispatchFailure` to the
Telnyx SDK's error (the error itself is rethrown, so `instanceof` checks keep
working). Telnyx's own codes (`errors[].code`, mapped by `TELNYX_FAILURES`)
come first:

- `40300` (recipient sent STOP), `40310` and `40012` (invalid destination),
  `40001`, `40004`, `40008` (not routable, rejected, undeliverable): `person`,
  never counted.
- `40010` (sender not registered), `40013`, `40305`, `40311` (invalid source,
  from address or profile): `sender` (fails at once).
- `40011` (sender rate): `busy`. `10009`: `credentials`. An insufficient
  balance message: `allowance`.
- Otherwise 401/403 are `credentials`, 429 `busy`, 5xx and lost connections
  `down`, any other 400/422 `refused`.
- A send already in flight, or an idempotency key reused with another payload,
  is a decision about that send and never counted.

What sending can't see is the profile itself: if its webhook URL changes, sends
still go out but receipts, replies and opt-outs stop arriving.
`@absolutejs/dispatch-telnyx/health` checks that:

```ts
import { createTelnyxReadinessHealthCheck } from "@absolutejs/dispatch-telnyx/health";

createHealthChecker({
  checks: [
    createTelnyxReadinessHealthCheck({
      client: telnyx,
      messagingProfileId,
      webhookUrl: "https://app.example.com/webhooks/telnyx/messaging",
    }),
  ],
});
```

`telnyx_readiness` uses the live part of `inspectTelnyxMessagingReadiness`
(profile enabled, webhook bound and, with `rcsAgentId`, the RCS agent
attached), leaving out the launch attestations. It asks Telnyx at most once per
`cacheMs` (default 10 min; a failed read is retried after 1 min). Refused
credentials fail; a Telnyx that can't be read only warns. `@absolutejs/health`
is an optional peer dependency, needed only for this entry point.

Webhook events go through the `@absolutejs/reliability` inbox and idempotent
sends through its operation store, both watched there. Forged webhooks are
refusals and never counted. Needs `@absolutejs/dispatch` 0.10.4 or later to
read `dispatchFailure`.

## License

Apache-2.0.

## Dispatch 0.10 migration

Stop all 0.1 workers, apply WEBHOOK_INBOX_POSTGRES_MIGRATION_0_2 once in a transaction and review unfinished deliveries. Use Reliability 0.2 stores. Drain only trusted streams and reconcile every effect before replay. Configure the same consent ledger, resolver and handler for direct delivery and reviewed replay.

### Protected callback migration

Stop legacy writers and inventory historical events before enabling this version. Install Dispatch 0.11.1 and DISPATCH_INBOX_SCHEMA_SQL. Use createPostgresDispatchInbox with one immutable provider, tenant, verified account and stream, transactional runner, protected codec, live authorize and independent verifyReview callbacks. Pass the resulting object as managed to both intake and drain. Use independent streams for separate accounts. Bind Sinch streams to application IDs. AWS and Infobip verification must return the authenticated account identifier. Restrict synthetic mode and old memory stores to isolated offline fixtures.

Acknowledge after durable admission. Set inline to true for post-commit execution through the same guarded worker. Investigate pending attempts with the original tenant and account. Confirm verified effects or verify no effect including consent changes before audited release. Do not replay uncertain events or treat provider acceptance as delivery.
