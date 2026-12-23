# @absolutejs/dispatch-smsboosting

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

Use SMSBoosting as an SMS provider for AbsoluteJS Dispatch. Configure the HTTPS API base URL issued for your gateway account. The public reference shows an IP and port. Confirm the production URL, account authentication mode and gateway time zone with SMSBoosting before sending live traffic.

```ts
import { createDispatcher } from "@absolutejs/dispatch";
import { createSmsBoostingAdapter } from "@absolutejs/dispatch-smsboosting";

const messaging = createSmsBoostingAdapter({
  baseUrl: process.env.SMSBOOSTING_BASE_URL!,
  account: process.env.SMSBOOSTING_ACCOUNT!,
  password: process.env.SMSBOOSTING_PASSWORD!,
  defaultSender: "ACME",
});
const dispatch = createDispatcher({ protection, messaging });
const receipt = await dispatch.messaging({
  to: { transport: "sms", address: "+12025550100" },
  content: { kind: "text", text: "Your order is ready." },
});
```

The adapter accepts one E.164 recipient per send and preserves the provider's tracking ID as a string. Keyed sends require an `IdempotentOperationStore<SmsBoostingOutcome>` from `@absolutejs/reliability`. Use its PostgreSQL implementation across processes. Uncertain submissions stop for reconciliation. Insufficient gateway credit is eligible for Dispatch provider failover. Content restrictions, ambiguous responses and transport errors stop the send.

For native scheduling set `schedulingTimeZone` to the gateway's IANA time zone and supply an ISO timestamp with an explicit offset. Schedule consent-scoped work in your application so consent can be evaluated at send time.

## Gateway operations

`createSmsBoostingClient(options)` exposes `sendBatch(messages)` for up to 10,000 submissions with per-recipient accepted IDs and a failure count, `getBalance()`, `getReports(ids)` for up to 200 tracking IDs, `receive(startTime?)` for inbound messages, and `createJob(input)` for bulk or recurring jobs. Polling inbound messages consumes them on the gateway. Persist returned messages promptly and deduplicate by account and ID. Reports retain the raw status because the gateway documents distinct submission and delivery modes.

Sends use JSON POST. The documented read endpoints require authenticated GET, so redact request URLs in proxy and application logs. For accounts configured for signed requests, provide `signing.key` and an atomic, monotonically increasing `signing.nextSequence` shared across workers. Configure approved senders in the gateway account.

## Report callbacks

Mount `createSmsBoostingReportHandler({ account, inbox, verify })` on a PUT route and configure its URL in the gateway. Supply an account-specific durable webhook inbox from `@absolutejs/reliability` and authenticate the callback in `verify` using the mechanism agreed with your gateway. The public protocol specifies no callback signature. Run `drainSmsBoostingReports({ inbox, onEvent })` in a worker. Successful submission reports map to `sent`. Consumers should process normalized event IDs idempotently.

[SMSBoosting gateway reference](https://smsboosting.com/api-support/)

## Health

Sending is watched by `@absolutejs/dispatch/health` (`dispatch_messaging`), so
this adapter has no checks of its own. Its errors carry `dispatchFailure`, from
the gateway's documented status codes (`SMSBOOSTING_FAILURES`):

- `-1` auth error, `-2` IP restricted, `-13` user locked: `credentials` (fail at once).
- `-10` insufficient channel balance: `allowance` (fails at once; still failover-eligible).
- `-8` empty number, `-9` invalid number: `person`, never counted.
- Content refusals (`-3` to `-7`) and undocumented codes: `refused`.
- `SmsBoostingHttpError`: 5xx or no answer at all is `down`, 401/403 `credentials`, 429 `busy`.

Report callbacks go through the `@absolutejs/reliability` webhook inbox and
keyed sends through its operation store, both watched there. Needs
`@absolutejs/dispatch` 0.10.4 or later to read `dispatchFailure`.

## Dispatch 0.10 migration

Stop all 0.1 workers, apply WEBHOOK_INBOX_POSTGRES_MIGRATION_0_2 once in a transaction and review unfinished deliveries. Use Reliability 0.2 stores. Drain only trusted streams and reconcile every effect before replay. Report timestamps use the 14-digit provider timestamp as UTC. Reconcile old report payloads that used receipt time before redelivery.

### Protected callback migration

Stop legacy writers and inventory historical events before enabling this version. Install Dispatch 0.11.1 and DISPATCH_INBOX_SCHEMA_SQL. Use createPostgresDispatchInbox with one immutable provider, tenant, verified account and stream, transactional runner, protected codec, live authorize and independent verifyReview callbacks. Pass the resulting object as managed to both intake and drain. Use independent streams for separate accounts. Bind Sinch streams to application IDs. AWS and Infobip verification must return the authenticated account identifier. Restrict synthetic mode and old memory stores to isolated offline fixtures.

Acknowledge after durable admission. Set inline to true for post-commit execution through the same guarded worker. Investigate pending attempts with the original tenant and account. Confirm verified effects or verify no effect including consent changes before audited release. Do not replay uncertain events or treat provider acceptance as delivery.
