# @absolutejs/dispatch-aws-end-user-messaging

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

AWS End User Messaging adapter for AbsoluteJS Dispatch. It uses AWS SDK v3 and IAM credentials to send SMS, MMS, plain or rich RCS, managed Notify templates, and WhatsApp messages.

Use an AWS phone pool as `originationIdentity` to get provider-managed RCS-to-SMS fallback. Put identities for only one consented use case in each pool. Configure an event destination and a Protect configuration for delivery telemetry and AIT fraud controls.

```ts
import { PinpointSMSVoiceV2Client } from "@aws-sdk/client-pinpoint-sms-voice-v2";
import { SocialMessagingClient } from "@aws-sdk/client-socialmessaging";
import { createAwsEndUserMessagingAdapter } from "@absolutejs/dispatch-aws-end-user-messaging";

const messaging = createAwsEndUserMessagingAdapter({
  client: new PinpointSMSVoiceV2Client({ region: "us-east-1" }),
  configurationSetName: "alerts-events",
  originationIdentity: process.env.AWS_EUM_POOL_ARN!,
  protectConfigurationId: process.env.AWS_EUM_PROTECT_ID,
  socialClient: new SocialMessagingClient({ region: "us-east-1" }),
  whatsappPhoneNumberId: process.env.AWS_WHATSAPP_PHONE_NUMBER_ID,
});
```

Template content uses AWS Notify when `notifyConfigurationId` is configured. Rich RCS accepts the provider request body under `message.extensions.aws.rcs`. WhatsApp template or rich payloads can be supplied under `message.extensions.aws.whatsapp`; ordinary text messages are generated automatically.

## Dispatch 0.10 migration

Stop all 0.1 workers, apply WEBHOOK_INBOX_POSTGRES_MIGRATION_0_2 once in a transaction and review unfinished deliveries. Use Reliability 0.2 stores. Drain only trusted streams and reconcile every effect before replay. Set a trusted streamId per source instead of relying on the request header. The default is events. Preserve the prior stream ID when migrating.

## Health

Sending is watched by `@absolutejs/dispatch/health` (`dispatch_messaging`), so
this adapter has no checks of its own. It tells those checks what each failure
means: an exception the AWS SDK raises is rethrown as an
`AwsEndUserMessagingError` that keeps its name, message, `$metadata` and
`Reason`, and adds `dispatchFailure`.

- `ThrottlingException`, `TooManyRequestsException`: `busy` (AWS often sends
  these as a 400, which would otherwise read as a refusal).
- `ServiceQuotaExceededException`: `allowance` (fails at once).
- `AccessDeniedException` and refused or expired AWS credentials:
  `credentials` (fails at once).
- `InternalServerException`, `ServiceUnavailableException` and any 5xx: `down`.
- A `Reason` naming the recipient (opted out, invalid or unverified number,
  blocked destination country): `person`, never counted.

The adapter's own refusals (no text, unsupported transport) keep their text.
Delivery events go through the `@absolutejs/reliability` webhook inbox, which
is watched there. Needs `@absolutejs/dispatch` 0.10.4 or later to read
`dispatchFailure`.

### Protected callback migration

Stop legacy writers and inventory historical events before enabling this version. Install Dispatch 0.11.1 and DISPATCH_INBOX_SCHEMA_SQL. Use createPostgresDispatchInbox with one immutable provider, tenant, verified account and stream, transactional runner, protected codec, live authorize and independent verifyReview callbacks. Pass the resulting object as managed to both intake and drain. Use independent streams for separate accounts. Bind Sinch streams to application IDs. AWS and Infobip verification must return the authenticated account identifier. Restrict synthetic mode and old memory stores to isolated offline fixtures.

Acknowledge after durable admission. Set inline to true for post-commit execution through the same guarded worker. Investigate pending attempts with the original tenant and account. Confirm verified effects or verify no effect including consent changes before audited release. Do not replay uncertain events or treat provider acceptance as delivery.
