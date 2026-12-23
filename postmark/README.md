# @absolutejs/dispatch-postmark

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

Postmark-backed `EmailAdapter` for
[@absolutejs/dispatch](https://github.com/absolutejs/dispatch).

**Docs:** [absolutejs.com/documentation/dispatch#postmark](https://absolutejs.com/documentation/dispatch#postmark)

## Install

```sh
bun add @absolutejs/dispatch @absolutejs/dispatch-postmark postmark
```

## Usage

```ts
import { ServerClient } from "postmark";
import { createDispatcher } from "@absolutejs/dispatch";
import { createPostmarkAdapter } from "@absolutejs/dispatch-postmark";

const postmark = new ServerClient(process.env.POSTMARK_SERVER_TOKEN!);

const dispatcher = createDispatcher({
  protection,
  email: createPostmarkAdapter({
    client: postmark,
    defaultFrom: "no-reply@acme.io",
    // Optional — defaults to Postmark's transactional stream.
    // messageStream: 'broadcast',
  }),
});

await dispatcher.email({
  to: "alice@example.com",
  subject: "Welcome to Acme",
  text: "Click here to verify: ...",
  // metadata.tag → Postmark Tag (single-string analytics segment);
  // other string entries → Postmark Metadata (string→string map):
  metadata: { tag: "onboarding", campaign: "welcome-v2" },
});
```

## API

```ts
createPostmarkAdapter({
  client,             // Required — your `new ServerClient(serverToken)`
  defaultFrom?,       // Required if your messages don't set `from`
  messageStream?,     // Default: Postmark's transactional stream
  mapMetadata?,       // Customize EmailMessage.metadata → Postmark Tag/Metadata
})
```

### `mapMetadata`

By default the adapter:

- Extracts `metadata.tag` (string) into Postmark's `Tag` field
  (a single-string analytics segment per message)
- Maps every OTHER **string-valued** entry into Postmark's `Metadata`
  (a string→string map)
- Filters out non-string values (Postmark Metadata values must be
  strings)

Override to customize:

```ts
createPostmarkAdapter({
  client: postmark,
  mapMetadata: (metadata) => ({
    Tag: typeof metadata.flow === "string" ? metadata.flow : "transactional",
    Metadata: { tenant: String(metadata.tenant ?? "unknown") },
  }),
});
```

## Error mapping

Postmark's response shape:

```ts
{
  MessageID, SubmittedAt, To, ErrorCode, Message;
}
```

- `ErrorCode !== 0` (and not undefined) → adapter throws with
  `Postmark ErrorCode <n>: <Message>`. `@absolutejs/dispatch`'s error
  path records the exception on the `dispatch.email.send` span, bumps
  the failed counter, and emits `dispatch.email.failed`.
- `ErrorCode === 0` (or undefined) → treated as success.
  `DispatchResult.id` = `response.MessageID`.

## Health

Sending is watched by `@absolutejs/dispatch/health` (`dispatch_email`), so this
adapter has no checks of its own. It tells those checks what each failure
means: every failure is thrown as a `PostmarkSendError` carrying Postmark's
`code`, the HTTP `status` and `dispatchFailure`, whether Postmark's client threw
it or the response held a non-zero `ErrorCode`.

| ErrorCode     | Meaning                                                            | `dispatchFailure`             |
| ------------- | ------------------------------------------------------------------ | ----------------------------- |
| 10            | bad or missing server token                                        | `credentials` (fails at once) |
| 300, 406      | invalid request, inactive recipient                                | `person` (never counts)       |
| 400, 401, 412 | sender signature missing, unconfirmed, or account pending approval | `sender` (fails at once)      |
| 405           | not allowed to send (credits or account held)                      | `allowance` (fails at once)   |
| 429           | rate limited                                                       | `busy`                        |

Other codes are left to the status. A network failure is passed through as it
is, so it still reads as Postmark being unreachable. Needs
`@absolutejs/dispatch` 0.10.4 or later to read `dispatchFailure`; older versions
fall back to the message text.

## License

[Apache 2.0](../LICENSE). Tier B substrate-adjacent — rides
`@absolutejs/dispatch` (BSL Tier A) and `postmark` (MIT).
