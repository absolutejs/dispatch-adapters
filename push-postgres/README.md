# @absolutejs/dispatch-push-postgres

## Dispatch 0.14 migration

Live routes require verified recipient preferences bound to the original operation
before enqueue. Quarantine old jobs. Recheck permissions for each device, phone
number and email address. Use a fresh key after any preference change. Examples
below involving provider schedules, transport fallback, low-level sends or topic
audiences are for offline fixtures only. Use explicit destinations and host queues.
For consent webhooks persist authenticated STOP through recordStop before
acknowledgement. START is evidence for separate clearance. Never grant on START.

## Breaking migration

Stop writers, inventory and quarantine old keys. Supply protected Dispatch 0.12 grants and a fresh reviewed cutover prefix. See [Dispatch protection](https://github.com/absolutejs/dispatch#native-push-cutover-in-012). Use inventoryLegacyDispatch with a read-only runner and paginate by operationId. Retain the entire original table for reconciliation. Legacy claims are incompatible with live grants.

Stop old workers before applying PUSH_SUBSCRIPTION_POSTGRES_SCHEMA. Retain old rows for inventory. Require a verified new registration for each device and pass the adapter's nativeRoute as route. Configure protection.native.verifyRegistration and protection.native.capture. Apply DISPATCH_CAPTURE_SQL and use createPostgresDispatchCapture with a protected codec. Record exact attempts in protected storage before authorizing them. A matching response confirms provider acceptance. Use PUSH_ACK_SCHEMA_SQL and createPostgresPushAcknowledgements with independent proof from the registered device for delivery.

After a failed retirement write, recoverNativePush checks the protected receipt and retires only the original revision. Investigate missing evidence without resending. Never run old and new writers together.

Production persistence for the provider-neutral push lifecycle in `@absolutejs/dispatch`.

The store supports APNs, FCM, and structured Web Push subscriptions. Its schema
is additive: applying the current schema upgrades existing native-only tables,
backfills their credential identity, and keeps native token rows intact.

It stores tenant-isolated device registrations, user/device/topic targeting state, invalid-token retirement, and legacy claims. Apply PUSH_SUBSCRIPTION_POSTGRES_SCHEMA and Dispatch DISPATCH_SCHEMA_SQL, then compose the stores with `createPushLifecycle`.

```ts
import { createPushLifecycle } from "@absolutejs/dispatch";
import { createPostgresPushSubscriptionStore } from "@absolutejs/dispatch-push-postgres";
import { createPostgresTransactionRunner } from "@absolutejs/reliability";

const runner = createPostgresTransactionRunner(pool);
const lifecycle = createPushLifecycle({
  protection,
  adapterFor: ({ platform, tenant }) => resolveTenantAdapter(tenant, platform),
  store: createPostgresPushSubscriptionStore(runner),
});
```

Registration is atomic across a stable `(tenant, platform, deviceId)` identity
and provider credential (native token or Web Push endpoint). Credential rotation
retains the subscription identity and removes superseded records inside the same
fenced transaction.

### 0.6 offline migration

Stop older writers, back up and apply PUSH_SUBSCRIPTION_POSTGRES_SCHEMA before accepting registrations. This seeds permanent credential fingerprints including legacy rows. Inventory missing registration_revision or native_route and duplicate device IDs per tenant. Require operator review and delete only the exact inventoried rows offline after verified unsubscribe. Keep absolute_push_history. Re-enroll with new credentials and server-selected routes. Updates require the existing id, device, user and expected revision. Removal requires owner and revision. Use retire with captured evidence for provider invalidation.
