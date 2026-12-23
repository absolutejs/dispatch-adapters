# @absolutejs/dispatch-twilio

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

Production Twilio SMS, MMS, RCS, and WhatsApp for `@absolutejs/dispatch`, with
consent enforcement, signed webhooks and Event Streams, carrier-registration
helpers, bounded durable inboxes, and operational readiness checks.

## Install

```sh
bun add @absolutejs/dispatch @absolutejs/dispatch-twilio twilio
bun add @absolutejs/compliance # when using the shared consent ledger
```

## Send alerts

Every send uses a Twilio Messaging Service and a public status callback.

```ts
import { createDispatcher } from "@absolutejs/dispatch";
import { createTwilioAdapter } from "@absolutejs/dispatch-twilio";
import { Twilio } from "twilio";

const accountSid = process.env.TWILIO_ACCOUNT_SID!;
const client = new Twilio(accountSid, process.env.TWILIO_AUTH_TOKEN!);

const dispatcher = createDispatcher({
  protection,
  messaging: createTwilioAdapter({
    accountSid,
    client,
    messagingServiceSid: process.env.TWILIO_MESSAGING_SERVICE_SID!,
    statusCallbackUrl: "https://app.example.com/webhooks/twilio/messaging",
    smartEncoded: true,
    validityPeriod: 300,
  }),
});

await dispatcher.messaging({
  content: { kind: "text", text: "CPU usage has exceeded 90%." },
  consent: {
    programId: "pro-alerts",
    purpose: "incident-alerts",
  },
  privacy: {
    addressRetention: "obfuscate",
    contentRetention: "discard",
  },
  tenant: "tenant-a",
  to: { address: "+12025550100", transport: "sms" },
});
```

RCS fallback is declared as a route, so the compliance policy automatically
checks consent for both transports:

```ts
await dispatcher.messaging({
  content: { kind: "template", id: "HX0123456789abcdef0123456789abcdef" },
  consent: {
    programId: "pro-alerts",
    purpose: "incident-alerts",
  },
  fallbacks: [
    {
      from: { address: "+12025550199", transport: "sms" },
      transport: "sms",
    },
  ],
  to: { address: "+12025550100", transport: "rcs" },
});
```

Omit `fallbacks` to require RCS. Twilio rich content uses a published `HX`
Content SID through `content.kind: "template"`; portable text and media content
use their own exclusive content variants.

### Idempotency and tenant isolation

```ts
import {
  createPostgresTwilioIdempotencyStore,
  TWILIO_IDEMPOTENCY_POSTGRES_SCHEMA,
} from "@absolutejs/dispatch-twilio";

const adapter = createTwilioAdapter({
  accountSid,
  client,
  idempotencyStore: createPostgresTwilioIdempotencyStore(postgresPool),
  messagingServiceSid,
  statusCallbackUrl,
  resolveTenant: (tenant) => tenantTwilioConfiguration(tenant),
});
```

Apply `TWILIO_IDEMPOTENCY_POSTGRES_SCHEMA` first. The pool must expose
`connect()` so transactions use one checked-out connection. Keys are scoped by
Twilio account and tenant, bound to a canonical payload fingerprint, and fenced.
Completed results are replayed. Conflicting payloads fail. An ambiguous network
result becomes `TwilioIdempotencyIndeterminateError` instead of being sent
again.

Provider-native scheduling is disabled by default. Prefer an application queue
that re-evaluates consent immediately before sending. Explicit native schedules
must be 15 minutes to 35 days away and cannot carry a consent scope. Use
`createTwilioScheduledMessageManager()` to inspect or cancel them.

## Consent and signed messaging webhooks

```ts
import {
  createMessagingConsentDispatchPolicy,
  createMessagingConsentLedger,
  createPostgresMessagingConsentStore,
} from "@absolutejs/compliance";
import {
  createPostgresTwilioLifecycleStore,
  createTwilioWebhookHandler,
} from "@absolutejs/dispatch-twilio";

const consent = createMessagingConsentLedger({
  audit,
  store: createPostgresMessagingConsentStore(postgresPool),
});
const lifecycleStore = createPostgresTwilioLifecycleStore(postgresPool);

const handleTwilioWebhook = createTwilioWebhookHandler({
  publicUrl: "https://app.example.com/webhooks/twilio/messaging",
  resolveAccount: (untrustedAccountSid) =>
    accountDirectory.get(untrustedAccountSid),
  store: lifecycleStore,
  consent: {
    ledger: consent,
    resolveScopes: (event) =>
      ["sms", "rcs"].map((transport) => ({
        programId: "pro-alerts",
        purpose: "incident-alerts",
        recipient: event.from!.address,
        tenant: "tenant-a",
        transport,
      })),
  },
  onEvent: async (event) => alerts.recordTwilioEvent(event),
});
```

`resolveAccount` returns only known `{ accountSid, authTokens,
messagingServiceSids? }` records. Put the current token first and a still-valid
previous token second during rotation. The fixed `publicUrl` is used for
signature validation; forwarded host/protocol headers are not trusted.

STOP may resolve to multiple program transports so program consent
stays synchronized. Twilio's RCS Advanced Opt-Out behavior has provider
limitations, so production readiness requires an explicit tested mitigation.

### Durable lifecycle inbox

Apply `TWILIO_LIFECYCLE_POSTGRES_SCHEMA` before constructing the Postgres
store. It atomically deduplicates events, rejects status regressions, and leases
consumer work. It accepts both `SM` and `MM` SIDs, records the actual fallback
transport, and includes interactive `ButtonPayload`/`ButtonText` fields.

Raw form payloads are discarded by default. Normalized recovery data has a
seven-day default retention window and configurable address/content redaction.
Use `exportMessage()` and `purgeExpired()` for privacy workflows. Run
`drainTwilioWebhookInbox()` from a worker so accepted work survives beyond
Twilio's retry window.

## Event Streams

`createTwilioEventStreamHandler()` validates the raw JSON body signature and
handles CloudEvent batches. Use `createPostgresTwilioEventStreamStore()` after
applying `TWILIO_EVENT_STREAM_POSTGRES_SCHEMA`; it provides atomic deduplication,
bounded retention, optional product-specific redaction, and recovery through
`drainTwilioEventStreamInbox()`.

## Carrier compliance and ISV onboarding

```ts
const registration = createTwilioComplianceManager(client);

const campaign = await registration.registerA2PCampaign(messagingServiceSid, {
  brandRegistrationSid,
  description,
  messageFlow,
  messageSamples: [sampleOne, sampleTwo],
  usAppToPersonUsecase: "ACCOUNT_NOTIFICATION",
  hasEmbeddedLinks: false,
  hasEmbeddedPhone: false,
  privacyPolicyUrl,
  termsAndConditionsUrl,
});

const status = await registration.inspect({
  kind: "a2p",
  customerProfileSid,
  brandRegistrationSid,
  messagingServiceSid,
  campaignSid: campaign.sid,
});
```

Inspection targets are complete discriminated workflows, so a partial set of
green resources cannot report ready. Toll-free submission requires its Trust
Hub profile and current business registration fields; failed checks expose
rejection reasons, error codes, and edit/resubmission windows.

ISVs can call `initializeTollFreeEmbeddableInquiry()` to obtain the inquiry ID
and ephemeral session token for Twilio's Compliance Embeddable. Keep Twilio
credentials server-side and expose that token only to the authenticated end
customer.

## Operational readiness

```ts
const report = await inspectTwilioMessagingReadiness({
  client,
  expectedAccountSid: accountSid,
  inboundWebhookUrl,
  messagingServiceSid,
  requiresUsA2PRegistration: true,
  requiresRcsSender: true,
  rcsAssertions: {
    senderApproved: true,
    advancedOptOutMitigationTested: true,
  },
  statusCallbackUrl,
  store: lifecycleStore,
  assertions: {
    consentEvidenceStored: true,
    optOutConfigured: true,
    privacyPolicyPublished: true,
    termsPublished: true,
  },
});
```

The report checks account/service binding, webhook configuration, sender pools,
A2P attachment, durable storage, consent, policy disclosures, RCS approval, and
opt-out testing. Its scope is always `operational-not-legal-certification`.

## Health

Sending is watched by `@absolutejs/dispatch/health` (`dispatch_messaging`).
The adapter tells it what each failure means through `dispatchFailure`, added
to the Twilio SDK's `RestException` (rethrown as it is) and set on
`TwilioSendError`. Twilio's error codes (`TWILIO_FAILURES`) come first:

- `21610` (recipient replied STOP), `21211`, `21612`, `21614`, `30003`–`30006`:
  `person`, never counted.
- `21212`, `21606`, `21659`, `21660`, `21703`, `30034` (unusable or unregistered
  sender): `sender` (fails at once). `21608` (trial account): `allowance`.
- `20003`, `20005`, `30002`: `credentials`. `20429`, `21611`, `30001`: `busy`.
  `21408`, `21617`, `30007`, `63016`: `refused`. `30008`: `down`.
- Otherwise 401/403 are `credentials`, 429 `busy`, 5xx `down`, any other 4xx
  `refused`. A send already in flight, or a key reused with another payload, is
  never counted.

The package's own stores and consumers have checks in
`@absolutejs/dispatch-twilio/health`. Nothing needs wiring: the stores made by
`createMemory…`/`createPostgres…` and the webhook and Event Streams consumers
record as they run.

```ts
import { createTwilioHealthChecks } from "@absolutejs/dispatch-twilio/health";

const checker = createHealthChecker({ checks: createTwilioHealthChecks() });
```

| Check               | Fails when                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `twilio_store`      | The lifecycle, Event Streams or idempotency store can't be reached, refuses the app's role or credentials, or its tables are missing. |
| `twilio_handlers`   | The app keeps failing to handle status callbacks, replies, opt-outs or Event Streams events (keyed by event kind or type).            |
| `twilio_operations` | Keyed sends are left with an unknown outcome because a worker stopped mid-way.                                                        |

A stale claim, a duplicate event, a conflicting idempotency payload and forged
or malformed webhooks are answers, never failures. `createTwilioEventStreamProcessor`
now checks that `publicUrl` uses HTTPS when it is created, as the webhook
processor does, instead of refusing every event. `@absolutejs/health` is an
optional peer dependency, needed only for this entry point. Needs
`@absolutejs/dispatch` 0.10.4 or later to read `dispatchFailure`.

## License

[Apache 2.0](../LICENSE).

### Cross-provider failover

With a Dispatch version that supports `messagingFailover`, this adapter recognizes a rejected create request carrying HTTP 429 and Twilio error 20429 as eligible for a backup provider. Timeouts and delivery events do not trigger a second submission. This works independently of Twilio's RCS-to-SMS fallback.

[Twilio error 20429](https://www.twilio.com/docs/api/errors/20429)

### Protected callback migration

Stop legacy writers and inventory historical events before enabling this version. Install Dispatch 0.11.1 and DISPATCH_INBOX_SCHEMA_SQL. Use createPostgresDispatchInbox with one immutable provider, tenant, verified account and stream, transactional runner, protected codec, live authorize and independent verifyReview callbacks. Pass the resulting object as managed to both intake and drain. Use independent streams for separate accounts. Bind Sinch streams to application IDs. AWS and Infobip verification must return the authenticated account identifier. Restrict synthetic mode and old memory stores to isolated offline fixtures.

Acknowledge after durable admission. Set inline to true for post-commit execution through the same guarded worker. Investigate pending attempts with the original tenant and account. Confirm verified effects or verify no effect including consent changes before audited release. Do not replay uncertain events or treat provider acceptance as delivery.

### Verified outbound route

Apply DISPATCH_CAPTURE_SQL. Supply createPostgresDispatchCapture(runner, codec), an exact account and a credential callback for that account. Use the returned adapter in createDispatcher and its retriesDisabled and verifyAcceptance hooks in protection. Keep live authorization and durable results enabled. Only use fixture in isolated tests. The route uses one HTTPS POST, captures the ID and independently fetches the accepted record. Use lookup(attempt) for separately authorized investigation. Hold missing captures, mismatches and lost responses for review. Never resubmit to resolve uncertainty.

Use createVerifiedTwilioAdapter with the account SID, auth token callback, serviceSid and explicit from and to numbers. For MMS configure mediaOrigins with exact HTTPS origins and extensions.twilio.sha256 with one approved lowercase digest per URL. Up to five files of 5 MiB each are checked against the provider media list. Redirected, unavailable or transformed media require review.

Configure separate twilio and twilio-events inboxes. Replace deliverTwilioWebhookEvent with drainTwilioWebhookInbox. During offline cutover call importTwilioPending in event ID order, passing after from the last result. Supply a durable audit callback, stopped-writer evidence and verifyPending returning the authenticated original only after independently verifying account, event, consent effects and absence of previous delivery. Keep legacy tables isolated and quarantine skipped records. Review terminal status history and reject historical retries at ingress before enabling new writers.
