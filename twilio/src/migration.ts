import { dispatchInbox, type DispatchInbox } from "@absolutejs/dispatch";
import type { TwilioPostgresClient } from "./postgresLifecycle";
import { twilioEnvelope } from "./webhooks";
import { twilioStreamEnvelope, type TwilioCloudEvent } from "./eventStreams";
import {
  classifyTwilioStatusTransition,
  type TwilioMessageStatus,
  type TwilioWebhookEvent,
} from "./lifecycle";

/** Offline only. The host must independently authenticate the original unredacted event and establish no prior effect. */
export async function importTwilioPending(options: {
  client: TwilioPostgresClient;
  managed: DispatchInbox;
  after?: string;
  limit?: number;
  review: {
    actor: string;
    reason: string;
    evidence: string;
    stoppedWriters: true;
  };
  verifyPending: (input: {
    scope: DispatchInbox["scope"];
    id: string;
    stored: unknown;
  }) => Promise<TwilioWebhookEvent | TwilioCloudEvent | undefined>;
  audit: (input: {
    scope: DispatchInbox["scope"];
    id: string;
    review: unknown;
    decision: "quarantine" | "approve";
  }) => Promise<void>;
}) {
  const { client, managed, after = "", limit = 100 } = options,
    scope = structuredClone(managed.scope),
    review = structuredClone(options.review);
  const stream = scope.provider === "twilio-events";
  if (
    (!stream && scope.provider !== "twilio") ||
    !dispatchInbox({ managed }, scope.provider) ||
    review.stoppedWriters !== true ||
    ![review.actor, review.evidence, review.reason].every(
      (v) => typeof v === "string" && v.trim(),
    ) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 500
  )
    throw Error("Offline Twilio review required");
  const { rows } = await client.query(
    stream
      ? "SELECT event_id,payload,expires_at_ms FROM absolute_twilio_event_stream_inbox WHERE completed_at_ms IS NULL AND event_id > $1 ORDER BY event_id LIMIT $2"
      : "SELECT e.event_id,e.payload,e.expires_at_ms,e.disposition,e.message_sid,s.status FROM absolute_twilio_webhook_events_v2 e LEFT JOIN absolute_twilio_message_status_v2 s USING(message_sid) WHERE e.completed_at_ms IS NULL AND e.event_id > $1 ORDER BY e.event_id LIMIT $2",
    [after, limit],
  );
  const results = [];
  for (const row of rows) {
    const id = String(row.event_id),
      expires = Number(row.expires_at_ms);
    let envelope;
    if (
      Number.isSafeInteger(expires) &&
      expires > Date.now() &&
      (stream || row.disposition === "accepted")
    ) {
      const original = structuredClone(
        await options.verifyPending({
          scope: structuredClone(scope),
          id,
          stored: structuredClone(row.payload),
        }),
      );
      if (original && stream && "id" in original && original.id === id) {
        try {
          envelope = twilioStreamEnvelope(original, scope.account);
        } catch {}
      } else if (
        original &&
        !stream &&
        "eventId" in original &&
        original.eventId === id &&
        original.provider === "twilio" &&
        original.providerAccountId === scope.account &&
        original.messageId === row.message_sid &&
        original.kind === (row.payload as TwilioWebhookEvent)?.kind &&
        (original.kind !== "delivery" || original.providerStatus === row.status)
      )
        envelope = twilioEnvelope(original);
    }
    if (Date.now() >= expires) envelope = undefined;
    await options.audit(
      structuredClone({
        scope,
        id,
        review,
        decision: envelope ? ("approve" as const) : ("quarantine" as const),
      }),
    );
    if (envelope && Date.now() >= expires)
      throw Error("Twilio migration expired during review");
    const disposition = envelope
      ? (
          await managed.admit(
            scope.provider,
            scope.account,
            [envelope],
            undefined,
            (a, b) =>
              classifyTwilioStatusTransition(
                a as TwilioMessageStatus,
                b as TwilioMessageStatus,
              ) === "accepted",
          )
        )[0]
      : "quarantined";
    results.push({ id, disposition });
  }
  return results;
}
