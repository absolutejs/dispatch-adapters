# @absolutejs/dispatch-apns

## Dispatch 0.14 migration

Live routes require verified recipient preferences bound to the original operation
before enqueue. Quarantine old jobs. Recheck permissions for each device, phone
number and email address. Use a fresh key after any preference change. Examples
below involving provider schedules, transport fallback, low-level sends or topic
audiences are for offline fixtures only. Use explicit destinations and host queues.
For consent webhooks persist authenticated STOP through recordStop before
acknowledgement. START is evidence for separate clearance. Never grant on START.

## Breaking migration

Stop writers, inventory and quarantine old keys. Supply protected Dispatch 0.12 grants and a fresh reviewed cutover prefix. Use createDispatcher or createPushLifecycle. Disable SDK retries and redirects and attest the route configuration per attempt. See [Dispatch protection](https://github.com/absolutejs/dispatch#native-push-cutover-in-012). Standalone send examples below illustrate payloads only. In production use a single shared copy of Dispatch and a host-approved route with protected results.

Stop old workers before applying PUSH_SUBSCRIPTION_POSTGRES_SCHEMA. Retain old rows for inventory. Require a verified new registration for each device and pass the adapter's nativeRoute as route. Configure protection.native.verifyRegistration and protection.native.capture. Apply DISPATCH_CAPTURE_SQL and use createPostgresDispatchCapture with a protected codec. Record exact attempts in protected storage before authorizing them. A matching response confirms provider acceptance. Use PUSH_ACK_SCHEMA_SQL and createPostgresPushAcknowledgements with independent proof from the registered device for delivery.

After a failed retirement write, recoverNativePush checks the protected receipt and retires only the original revision. Investigate missing evidence without resending. Never run old and new writers together.

Apple Push Notification service HTTP/2 `PushAdapter` for
`@absolutejs/dispatch`. It signs ES256 provider JWTs, reuses them for fifty
minutes, maintains pooled HTTP/2 sessions, and never exposes the `.p8` key to
dispatch messages or audit metadata.

```ts
import { createDispatcher } from "@absolutejs/dispatch";
import { createApnsAdapter } from "@absolutejs/dispatch-apns";

const apns = createApnsAdapter({
  bundleId: process.env.APNS_BUNDLE_ID!,
  keyId: process.env.APNS_KEY_ID!,
  privateKey: process.env.APNS_PRIVATE_KEY!,
  teamId: process.env.APNS_TEAM_ID!,
});

const dispatcher = createDispatcher({ protection, push: apns });
```

Call `apns.dispose()` during shutdown to drain its HTTP/2 sessions. Use
`environment: 'sandbox'` only for development registrations. Alert, background,
badge, sound, category, collapse, expiration, and mutable-content controls are
available through message metadata.

Live operation uses the built-in single-attempt transport. Only isolated synthetic fixtures may inject a transport. Keep provider credentials out of fixtures. Return the opaque absolutePushReceipt field from the device through an independently authenticated acknowledgement endpoint. Never treat the field alone as identity.

Dispatch supplies the apns-id. Omit metadata.id. Use the exact team, application topic and environment for each route. Only a matching 410 with ExpiredToken or Unregistered and an invalidation time within this registration can retire it. Hold other failures for review.
