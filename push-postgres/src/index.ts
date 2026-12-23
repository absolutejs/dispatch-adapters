const conflict = () =>
  Object.assign(Error("Installation conflict"), {
    name: "PushInstallationOwnershipError",
  });
import type {
  PushFanoutClaimStore,
  PushSubscription,
  PushSubscriptionQuery,
  PushSubscriptionStore,
} from "@absolutejs/dispatch";
import {
  IDEMPOTENT_OPERATION_POSTGRES_SCHEMA,
  operationId,
  type IdempotentOperationStore,
  type TransactionRunner,
} from "@absolutejs/reliability";

export { IDEMPOTENT_OPERATION_POSTGRES_SCHEMA } from "@absolutejs/reliability";

export const PUSH_SUBSCRIPTION_POSTGRES_SCHEMA = `
CREATE TABLE IF NOT EXISTS absolute_push_subscriptions (
  tenant text NOT NULL,
  id text NOT NULL,
  user_id text NOT NULL,
  device_id text NOT NULL,
  platform text NOT NULL,
  token text,
  web_push_subscription jsonb,
  credential_key text NOT NULL,
  topics text[] NOT NULL DEFAULT '{}',
  locale text,
  enabled boolean NOT NULL,
  invalid_reason text,
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL,
  last_seen_at_ms bigint NOT NULL,
  PRIMARY KEY (tenant, id)
);
ALTER TABLE absolute_push_subscriptions
  ADD COLUMN IF NOT EXISTS web_push_subscription jsonb;
ALTER TABLE absolute_push_subscriptions
  ADD COLUMN IF NOT EXISTS credential_key text;
UPDATE absolute_push_subscriptions
  SET credential_key = token
  WHERE credential_key IS NULL AND token IS NOT NULL;
ALTER TABLE absolute_push_subscriptions ALTER COLUMN token DROP NOT NULL;
ALTER TABLE absolute_push_subscriptions
  DROP CONSTRAINT IF EXISTS absolute_push_subscriptions_platform_check;
ALTER TABLE absolute_push_subscriptions
  DROP CONSTRAINT IF EXISTS absolute_push_subscriptions_tenant_platform_token_key;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'absolute_push_subscriptions_credential_check'
      AND conrelid = 'absolute_push_subscriptions'::regclass
  ) THEN
    ALTER TABLE absolute_push_subscriptions
      ADD CONSTRAINT absolute_push_subscriptions_credential_check CHECK (
        (
          platform IN ('apns', 'fcm') AND token IS NOT NULL
          AND web_push_subscription IS NULL AND credential_key = token
        ) OR (
          platform = 'webpush' AND token IS NULL
          AND jsonb_typeof(web_push_subscription) = 'object'
          AND jsonb_typeof(web_push_subscription->'keys') = 'object'
          AND credential_key = web_push_subscription->>'endpoint'
          AND length(web_push_subscription->>'endpoint') > 0
          AND length(web_push_subscription->'keys'->>'auth') > 0
          AND length(web_push_subscription->'keys'->>'p256dh') > 0
        )
      );
  END IF;
END $$;
ALTER TABLE absolute_push_subscriptions ALTER COLUMN credential_key SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS absolute_push_subscriptions_credential_identity_idx
  ON absolute_push_subscriptions (tenant, platform, credential_key);
CREATE UNIQUE INDEX IF NOT EXISTS absolute_push_subscriptions_device_identity_idx
  ON absolute_push_subscriptions (tenant, platform, device_id);
ALTER TABLE absolute_push_subscriptions ADD COLUMN IF NOT EXISTS registration_revision text;
ALTER TABLE absolute_push_subscriptions ADD COLUMN IF NOT EXISTS native_route text;
ALTER TABLE absolute_push_subscriptions ADD COLUMN IF NOT EXISTS retirement_key text;
CREATE TABLE IF NOT EXISTS absolute_push_history(tenant text,platform text,credential bytea,PRIMARY KEY(tenant,platform,credential));
INSERT INTO absolute_push_history SELECT tenant,platform,sha256(convert_to(credential_key,'UTF8')) FROM absolute_push_subscriptions ON CONFLICT DO NOTHING;
CREATE INDEX IF NOT EXISTS absolute_push_subscriptions_user_idx
  ON absolute_push_subscriptions (tenant, user_id) WHERE enabled;
CREATE INDEX IF NOT EXISTS absolute_push_subscriptions_device_idx
  ON absolute_push_subscriptions (tenant, device_id) WHERE enabled;
CREATE INDEX IF NOT EXISTS absolute_push_subscriptions_topics_idx
  ON absolute_push_subscriptions USING gin (topics) WHERE enabled;
`;

const subscriptionBase = (row: Record<string, unknown>) => ({
  ...(row.native_route && row.registration_revision
    ? {
        route: String(row.native_route),
        revision: String(row.registration_revision),
      }
    : {}),
  createdAt: Number(row.created_at_ms),
  deviceId: String(row.device_id),
  enabled: Boolean(row.enabled),
  id: String(row.id),
  lastSeenAt: Number(row.last_seen_at_ms),
  ...(row.locale ? { locale: String(row.locale) } : {}),
  tenant: String(row.tenant),
  topics: Array.isArray(row.topics) ? row.topics.map(String) : [],
  updatedAt: Number(row.updated_at_ms),
  userId: String(row.user_id),
});

const fromRow = (row: Record<string, unknown>): PushSubscription => {
  const platform = String(row.platform);
  if (platform === "webpush") {
    const value = row.web_push_subscription;
    if (typeof value !== "object" || value === null || Array.isArray(value))
      throw new Error("[dispatch-push-postgres] invalid Web Push credential");
    const endpoint = Reflect.get(value, "endpoint");
    const keys = Reflect.get(value, "keys");
    const auth =
      typeof keys === "object" && keys !== null
        ? Reflect.get(keys, "auth")
        : null;
    const p256dh =
      typeof keys === "object" && keys !== null
        ? Reflect.get(keys, "p256dh")
        : null;
    if (
      typeof endpoint !== "string" ||
      typeof auth !== "string" ||
      typeof p256dh !== "string"
    )
      throw new Error("[dispatch-push-postgres] invalid Web Push credential");
    return {
      ...subscriptionBase(row),
      platform,
      subscription: { endpoint, keys: { auth, p256dh } },
    };
  }
  if (platform !== "apns" && platform !== "fcm")
    throw new Error("[dispatch-push-postgres] invalid push platform");
  if (typeof row.token !== "string")
    throw new Error("[dispatch-push-postgres] invalid native push token");
  return { ...subscriptionBase(row), platform, token: row.token };
};

const credentialColumns = (subscription: PushSubscription) =>
  subscription.platform === "webpush"
    ? {
        credentialKey: subscription.subscription.endpoint,
        token: null,
        webPushSubscription: JSON.stringify(subscription.subscription),
      }
    : {
        credentialKey: subscription.token,
        token: subscription.token,
        webPushSubscription: null,
      };

export const createPostgresPushSubscriptionStore = (
  runner: TransactionRunner,
): PushSubscriptionStore => ({
  retire: async ({ id, revision, route, registeredAt, tenant, key }) =>
    runner.transaction(async (client) => {
      if (
        ![id, revision, route, tenant, key].every(
          (x) => typeof x === "string" && x.trim(),
        ) ||
        !Number.isSafeInteger(registeredAt)
      )
        throw Error("Invalid retirement");
      const r = await client.query(
        "UPDATE absolute_push_subscriptions SET enabled=false, invalid_reason='provider-invalid', retirement_key=$6,updated_at_ms=CASE WHEN enabled THEN $7 ELSE updated_at_ms END WHERE tenant=$1 AND id=$2 AND registration_revision=$3 AND native_route=$4 AND last_seen_at_ms=$5 AND (enabled OR retirement_key=$6) RETURNING id",
        [tenant, id, revision, route, registeredAt, key, Date.now()],
      );
      return r.rows.length ? "retired" : "superseded";
    }),
  disable: async () => {
    throw Error("Conditional retirement required");
  },
  list: (query: PushSubscriptionQuery) =>
    runner.transaction(async (client) => {
      const values: unknown[] = [query.tenant];
      const where = ["tenant = $1"];
      const add = (sql: string, value: unknown) => {
        values.push(value);
        where.push(sql.replace("?", `$${values.length}`));
      };
      if (query.ids)
        add(
          "id IN (SELECT jsonb_array_elements_text(?::text::jsonb))",
          JSON.stringify(query.ids),
        );
      if (query.userId) add("user_id = ?", query.userId);
      if (query.deviceId) add("device_id = ?", query.deviceId);
      if (query.platform) add("platform = ?", query.platform);
      if (query.topic) add("? = ANY(topics)", query.topic);
      const found = await client.query(
        `SELECT registration_revision,native_route,tenant, id, user_id, device_id, platform, token, web_push_subscription, topics, locale, enabled, created_at_ms, updated_at_ms, last_seen_at_ms
       FROM absolute_push_subscriptions WHERE ${where.join(" AND ")} ORDER BY id`,
        values,
      );
      return found.rows.map(fromRow);
    }),
  remove: async ({ tenant, id, userId, expectedRevision }) =>
    runner.transaction(async (client) => {
      if (!expectedRevision || !userId) throw conflict();
      const removed = await client.query(
        "DELETE FROM absolute_push_subscriptions WHERE tenant=$1 AND id=$2 AND user_id=$3 AND registration_revision=$4 RETURNING id",
        [tenant, id, userId, expectedRevision],
      );
      if (!removed.rows.length) throw conflict();
    }),
  upsert: (value, expected) => {
    const subscription = structuredClone(value);
    return runner.transaction(async (client) => {
      if (!subscription.route?.startsWith(subscription.platform + ":"))
        throw conflict();
      const revision = crypto.randomUUID();
      const credential = credentialColumns(subscription);
      const lockKeys = [
        `${subscription.tenant}:device:${subscription.deviceId}`,
        `${subscription.tenant}:credential:${subscription.platform}:${credential.credentialKey}`,
      ].sort();
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0)), pg_advisory_xact_lock(hashtextextended($2, 0))",
        lockKeys,
      );
      const existing = await client.query(
        `SELECT registration_revision,native_route,tenant, id, user_id, device_id, platform, token, web_push_subscription, credential_key, topics, locale,
           enabled, created_at_ms, updated_at_ms, last_seen_at_ms
         FROM absolute_push_subscriptions
         WHERE tenant = $1 AND (device_id = $3 OR (platform = $2 AND credential_key = $4))
         ORDER BY (device_id = $3) DESC, created_at_ms ASC FOR UPDATE`,
        [
          subscription.tenant,
          subscription.platform,
          subscription.deviceId,
          credential.credentialKey,
        ],
      );
      const retained = existing.rows[0];
      if (
        existing.rows.length > 1 ||
        (retained
          ? !expected ||
            expected !== retained.registration_revision ||
            retained.id !== subscription.id ||
            retained.user_id !== subscription.userId ||
            retained.device_id !== subscription.deviceId ||
            retained.platform !== subscription.platform ||
            retained.native_route !== subscription.route
          : expected !== undefined)
      )
        throw conflict();
      if (retained?.credential_key !== credential.credentialKey) {
        const inserted = await client.query(
          "INSERT INTO absolute_push_history VALUES ($1,$2,sha256(convert_to($3::text,'UTF8'))) ON CONFLICT DO NOTHING RETURNING tenant",
          [
            subscription.tenant,
            subscription.platform,
            credential.credentialKey,
          ],
        );
        if (!inserted.rows.length) throw conflict();
      } else if (!retained.enabled) throw conflict();
      if (retained) {
        const updated = await client.query(
          `UPDATE absolute_push_subscriptions SET
             user_id = $3, device_id = $4, platform = $5, token = $6,
             web_push_subscription = $7::text::jsonb, credential_key = $8,
             topics = ARRAY(SELECT jsonb_array_elements_text($9::text::jsonb)), locale = $10, enabled = true,
             retirement_key=NULL,registration_revision=$13,native_route=$14,invalid_reason = NULL, updated_at_ms = $11, last_seen_at_ms = $12
           WHERE tenant = $1 AND id = $2
           RETURNING registration_revision,native_route,tenant, id, user_id, device_id, platform, token, web_push_subscription, topics,
             locale, enabled, created_at_ms, updated_at_ms, last_seen_at_ms`,
          [
            subscription.tenant,
            retained.id,
            subscription.userId,
            subscription.deviceId,
            subscription.platform,
            credential.token,
            credential.webPushSubscription,
            credential.credentialKey,
            JSON.stringify(subscription.topics),
            subscription.locale ?? null,
            subscription.updatedAt,
            subscription.lastSeenAt,
            revision,
            subscription.route ?? null,
          ],
        );
        const row = updated.rows[0];
        if (!row)
          throw new Error("[dispatch-push-postgres] update returned no row");
        return fromRow(row);
      }
      const result = await client.query(
        `INSERT INTO absolute_push_subscriptions
        (tenant, id, user_id, device_id, platform, token, web_push_subscription, credential_key, topics, locale, enabled, created_at_ms, updated_at_ms, last_seen_at_ms,registration_revision,native_route)
       VALUES ($1, $2, $3, $4, $5, $6, $7::text::jsonb, $8, ARRAY(SELECT jsonb_array_elements_text($9::text::jsonb)), $10, true, $11, $12, $13,$14,$15)
       RETURNING registration_revision,native_route,tenant, id, user_id, device_id, platform, token, web_push_subscription, topics, locale,
         enabled, created_at_ms, updated_at_ms, last_seen_at_ms`,
        [
          subscription.tenant,
          subscription.id,
          subscription.userId,
          subscription.deviceId,
          subscription.platform,
          credential.token,
          credential.webPushSubscription,
          credential.credentialKey,
          JSON.stringify(subscription.topics),
          subscription.locale ?? null,
          subscription.createdAt,
          subscription.updatedAt,
          subscription.lastSeenAt,
          revision,
          subscription.route ?? null,
        ],
      );
      const row = result.rows[0];
      if (!row)
        throw new Error("[dispatch-push-postgres] upsert returned no row");
      return fromRow(row);
    });
  },
});

export const createPostgresPushFanoutClaimStore = (
  store: IdempotentOperationStore<{ delivered: true }>,
  options: { leaseMs?: number } = {},
): PushFanoutClaimStore => {
  const leaseMs = options.leaseMs ?? 60_000;
  const scope = (key: string) => ({ key, namespace: "dispatch-push-fanout" });
  return {
    claim: async (key) => {
      const claim = await store.begin({
        fingerprint: key,
        leaseMs,
        scope: scope(key),
      });
      if (claim.disposition === "claimed") {
        await store.markExecuting(claim.operationId, claim.token);
        return { disposition: "claimed", token: claim.token };
      }
      if (claim.disposition === "completed")
        return { disposition: "completed" };
      if (
        claim.disposition === "indeterminate" ||
        claim.disposition === "conflict"
      )
        return { disposition: "indeterminate" };
      return { disposition: "in-flight" };
    },
    complete: (key, token) =>
      store.complete(operationId(scope(key)), token, { delivered: true }),
    fail: (key, token, reason) =>
      store.markIndeterminate(operationId(scope(key)), token, reason),
  };
};

/** Offline inventory only. Retain the original table intact, including unknown historical formats. */
export async function inventoryLegacyDispatch(
  runner: TransactionRunner,
  after = "",
  limit = 100,
) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
    throw Error("Invalid inventory limit");
  return runner.transaction(async (sql) =>
    (
      await sql.query(
        "SELECT operation_id,state FROM absolute_idempotent_operations WHERE operation_id > $1 AND left(operation_id,10) = $2 ORDER BY operation_id LIMIT $3",
        [after, '["dispatch', limit],
      )
    ).rows.map((row) => ({
      operationId: String(row.operation_id),
      state: String(row.state),
      disposition: "quarantined" as const,
    })),
  );
}
