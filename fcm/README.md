# @absolutejs/dispatch-fcm

## Breaking migration

Stop writers, inventory and quarantine old keys. Supply protected Dispatch 0.11 grants and a fresh reviewed cutover prefix. Use createDispatcher or createPushLifecycle. Disable SDK retries and redirects and attest the route configuration per attempt. See [Dispatch protection](https://github.com/absolutejs/dispatch#breaking-migration-to-011). Standalone send examples below illustrate payloads only. In production use a single shared copy of Dispatch and a host-approved route with protected results.

Firebase Cloud Messaging HTTP v1 `PushAdapter` for `@absolutejs/dispatch`.
It uses `google-auth-library` Application Default Credentials by default, so
access tokens remain short-lived and service-account keys do not enter message
payloads or dispatch core.

```ts
import { createDispatcher } from "@absolutejs/dispatch";
import { createFcmAdapter } from "@absolutejs/dispatch-fcm";

const dispatcher = createDispatcher({
  protection,
  push: createFcmAdapter({ projectId: process.env.FCM_PROJECT_ID! }),
});
```

Use `/topics/name` or `metadata.targetType: 'topic'` for a topic. FCM data
values are normalized to strings as required by HTTP v1. Advanced `android`,
`apns`, and `webpush` objects can be supplied in message metadata.

## Health

Sending is watched by `@absolutejs/dispatch/health` (`dispatch_push`, and
`dispatch_push_tokens` for devices FCM switches off), so this adapter has no
checks of its own. It tells those checks what each failure means: every
`FcmDispatchError` carries `dispatchFailure`, read from FCM's error code.

- One device's problem never counts: `UNREGISTERED`, and `INVALID_ARGUMENT`
  when FCM says the registration token is invalid.
- `INVALID_ARGUMENT` for anything else is the app's own message, `refused`.
- `SENDER_ID_MISMATCH`, `THIRD_PARTY_AUTH_ERROR` (the APNs or web push key on
  file), `PERMISSION_DENIED` and `UNAUTHENTICATED` fail at once as
  `credentials`.
- `QUOTA_EXCEEDED` is `busy`; `UNAVAILABLE`, `INTERNAL` and any other 5xx are
  `down`.

Google auth that returns no access token throws `FcmAuthError`
(`credentials`). Needs `@absolutejs/dispatch` 0.10.4 or later to read
`dispatchFailure`.
