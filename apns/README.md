# @absolutejs/dispatch-apns

## Breaking migration

Stop writers, inventory and quarantine old keys. Supply protected Dispatch 0.11 grants and a fresh reviewed cutover prefix. Use createDispatcher or createPushLifecycle. Disable SDK retries and redirects and attest the route configuration per attempt. See [Dispatch protection](https://github.com/absolutejs/dispatch#breaking-migration-to-011). Standalone send examples below illustrate payloads only. In production use a single shared copy of Dispatch and a host-approved route with protected results.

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

## Health

Sending is watched by `@absolutejs/dispatch/health` (`dispatch_push`, and
`dispatch_push_tokens` for devices APNs switches off), so this adapter has no
checks of its own. It tells those checks what each failure means: every
`ApnsDispatchError` carries `dispatchFailure`, read from Apple's `reason`.

- One device's problem never counts: `BadDeviceToken`, `DeviceTokenNotForTopic`,
  `ExpiredToken`, `Unregistered`.
- The app's own key, certificate or topic fails at once as `credentials`:
  `InvalidProviderToken`, `ExpiredProviderToken`, `MissingProviderToken`,
  `BadCertificate`, `BadCertificateEnvironment`, `BadEnvironmentKeyInToken`,
  `BadTopic`, `MissingTopic`, `TopicDisallowed`, `Forbidden`.
- `TooManyRequests` and `TooManyProviderTokenUpdates` are `busy`; `IdleTimeout`
  is `timeout`; `InternalServerError`, `ServiceUnavailable`, `Shutdown` and any
  other 5xx are `down`.
- Payloads and headers APNs rejects (`PayloadTooLarge`, `BadPriority`, …) are
  `refused`. Other reasons are left to the status and text.

A `.p8` key that can't sign a provider token throws `ApnsProviderKeyError`
(`credentials`) before any request is made. Needs `@absolutejs/dispatch` 0.10.4
or later to read `dispatchFailure`.
