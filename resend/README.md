# @absolutejs/dispatch-resend

## Dispatch 0.14 migration

Live routes require verified recipient preferences bound to the original operation
before enqueue. Quarantine old jobs. Recheck permissions for each device, phone
number and email address. Use a fresh key after any preference change. Examples
below involving provider schedules, transport fallback, low-level sends or topic
audiences are for offline fixtures only. Use explicit destinations and host queues.
For consent webhooks persist authenticated STOP through recordStop before
acknowledgement. START is evidence for separate clearance. Never grant on START.

## Breaking migration

Stop writers, inventory and quarantine old keys. Supply protected Dispatch 0.14 grants and a fresh reviewed cutover prefix. Use createDispatcher or createPushLifecycle. Disable SDK retries and redirects and attest the route configuration per attempt. Pass protection as the first argument to createResendEffectAdapterDriver and preserve the Execution effect identity. See [Dispatch protection](https://github.com/absolutejs/dispatch#breaking-migration-to-011). Standalone send examples below illustrate payloads only. In production use a single shared copy of Dispatch and a host-approved route with protected results.

Resend-backed `EmailAdapter` for
[@absolutejs/dispatch](https://github.com/absolutejs/dispatch).

**Docs:** [absolutejs.com/documentation/dispatch#adapters](https://absolutejs.com/documentation/dispatch#adapters)

## Install

```sh
bun add @absolutejs/dispatch @absolutejs/dispatch-resend resend
```

## Usage

```ts
import { Resend } from "resend";
import { createDispatcher } from "@absolutejs/dispatch";
import { createResendAdapter } from "@absolutejs/dispatch-resend";

const resend = new Resend(process.env.RESEND_KEY!);

const dispatcher = createDispatcher({
  protection,
  email: createResendAdapter({
    client: resend,
    defaultFrom: "no-reply@acme.io",
  }),
});

const result = await dispatcher.email({
  to: "alice@example.com",
  subject: "Welcome to Acme",
  text: "Click here to verify: ...",
  // String metadata becomes Resend tags by default:
  metadata: { campaign: "welcome-v2", priority: "high" },
});

console.log(result.id); // Resend's message id
```

## API

```ts
createResendAdapter({
  client,         // Required — your `new Resend(apiKey)`
  defaultFrom?,   // Required if your messages don't set `from`
  tagsFromMetadata?,  // Customize metadata → Resend tags mapping
})
```

### `tagsFromMetadata`

By default the adapter maps every **string-valued** entry in
`message.metadata` to a Resend tag. Non-string values (numbers,
booleans, objects) are filtered out — Resend requires `string` for
both `name` and `value`.

Override to customize:

```ts
createResendAdapter({
  client: resend,
  tagsFromMetadata: (metadata) => [
    // Always include the tenant
    ...(typeof metadata.tenant === "string"
      ? [{ name: "tenant", value: metadata.tenant }]
      : []),
    // Drop debug-only entries
  ],
});
```

## Error mapping

Resend's `{ data, error }` response shape becomes:

- `error` set → adapter throws (`@absolutejs/dispatch` records the
  exception on the `dispatch.email.send` span, bumps `failed`
  counter, emits `dispatch.email.failed` audit event).
- `data.id` present → `DispatchResult.id` = the Resend message id.
- `data.id` missing → `DispatchResult.id` is `undefined`,
  `result.provider` still `'resend'`.

## Health

Sending is watched by `@absolutejs/dispatch/health` (`dispatch_email`), so this
adapter has no checks of its own. It tells those checks what each failure
means: an error Resend answers with is thrown as a `ResendApiError` (which
extends `ResendEffectInputError`) carrying Resend's error name as `code`, the
HTTP `status` and `dispatchFailure`. The effect query driver throws the same.

| Resend error                                               | `dispatchFailure`                                   |
| ---------------------------------------------------------- | --------------------------------------------------- |
| `missing_api_key`, `invalid_api_key`, `restricted_api_key` | `credentials` (fails at once)                       |
| `invalid_from_address`                                     | `sender` (fails at once)                            |
| `daily_quota_exceeded`, `monthly_quota_exceeded`           | `allowance` (fails at once)                         |
| `rate_limit_exceeded`                                      | `busy`                                              |
| `concurrent_idempotent_requests`                           | `person` (the same send is in flight; never counts) |
| `application_error`, `internal_server_error`               | `down`                                              |
| `security_error`                                           | `refused`                                           |

Other errors, validation errors among them, are left to the status and text,
which already tell one person's invalid address from the app's own mistake. A
forged or malformed webhook is a decision, not a failure, so verification is
not counted. Needs `@absolutejs/dispatch` 0.10.4 or later to read
`dispatchFailure`.

## License

[Apache 2.0](../LICENSE). Tier B substrate-adjacent under the
AbsoluteJS licensing policy — rides `@absolutejs/dispatch` (BSL Tier
A) and `resend` (MIT).
The package also exports `resendEffectAdapterDescriptor` and
`createResendEffectAdapterDriver()` for `@absolutejs/execution`. The driver
accepts resolved credentials only in its execution context, requires the exact
Resend API destination and `email.send` effect, and forwards the durable effect
idempotency key to Resend. Hosts retain ownership of secret storage and provide
the narrow `clientForKey` factory at the final provider boundary.

## Durable effect webhook evidence

The effect driver adds an `abs_effect` Resend tag containing the durable effect
ID and declares its complete webhook setup: callback template, Standard
Webhooks headers, supported outbound events, exact secret alias,
last-verified-event health signal, and signed-event replacement rotation.
Hosts can pass the exact raw request
body, Standard Webhooks headers, project tenant ID, and that project's exact
`RESEND_WEBHOOK_SECRET` to `verifyResendEffectWebhook()`. It uses Resend's SDK
verifier before returning a normalized `EffectEvidenceRecord`; recipients,
sender, subject, headers, and the raw payload are never returned for storage.

The descriptor uses `webhook-query`: signed webhooks remain primary, while
`createResendEffectQueryDriver()` can retrieve an ambiguous send only when
Execution retained the exact Resend email ID returned by the original call.
The execution driver extracts that bounded reference without retaining the
provider response. The query fallback verifies the retrieved email ID and its
`abs_effect` tag before returning normalized evidence. If an ambiguous network
call returned no ID, the runtime skips this fallback before resolving the API
key and continues waiting for signed webhook or operator evidence; it never
replays the send.

All supported outbound `email.*` webhook events confirm that the `email.send`
effect was accepted by Resend, so the normalized effect outcome is
`confirmed_succeeded`. Delivery state remains explicit in `eventType` (for
example `email.delivered`, `email.bounced`, or `email.failed`) and must not be
confused with successful inbox delivery. Inbound `email.received`, contact,
domain, uncorrelated, and invalidly signed events are rejected.

Webhook signing secrets are host ingress credentials, not provider-send
credentials. Store one under the exact project secret alias
`RESEND_WEBHOOK_SECRET`; do not place it in an adapter installation or resolve
it during email sends.

### Verified outbound route

Apply DISPATCH_CAPTURE_SQL. Supply createPostgresDispatchCapture(runner, codec), an exact account and a credential callback for that account. Use the returned adapter in createDispatcher and its retriesDisabled and verifyAcceptance hooks in protection. Keep live authorization and durable results enabled. Only use fixture in isolated tests. The route uses one HTTPS POST, captures the ID and independently fetches the accepted record. Use lookup(attempt) for separately authorized investigation. Hold missing captures, mismatches and lost responses for review. Never resubmit to resolve uncertainty.

Use createVerifiedResendAdapter with a bearer API key, explicit from, to, subject, text and/or HTML, and optional cc and bcc. Include the exact plain-text alternative when using HTML to avoid mismatches from generated text. Provider tags bind the attempt. Unsupported options fail closed.
