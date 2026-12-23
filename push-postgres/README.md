# @absolutejs/dispatch-push-postgres

## Breaking migration

Stop writers, inventory and quarantine old keys. Supply protected Dispatch 0.11 grants and a fresh reviewed cutover prefix. See [Dispatch protection](https://github.com/absolutejs/dispatch#breaking-migration-to-011). Use inventoryLegacyDispatch with a read-only runner and paginate by operationId. Retain the entire original table for reconciliation. Legacy claims are incompatible with live grants.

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
