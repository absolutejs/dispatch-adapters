import { recheckDispatchPermit } from "@absolutejs/dispatch";
import { consumeDispatchPermit } from "@absolutejs/dispatch";
/**
 * @absolutejs/dispatch-postmark — Postmark-backed `EmailAdapter` for
 * `@absolutejs/dispatch`.
 *
 * Takes the user's Postmark `ServerClient`. Maps `EmailMessage` to
 * Postmark's `sendEmail` params; surfaces `MessageID` as
 * `DispatchResult.id`.
 *
 * Postmark's response shape:
 * ```
 * { To, SubmittedAt, MessageID, ErrorCode, Message }
 * ```
 *
 * `ErrorCode !== 0` indicates a Postmark-side rejection (validation,
 * suppression, etc). The adapter throws so
 * `@absolutejs/dispatch`'s error path runs (`dispatch.email.failed`
 * audit event, span ERROR, failed counter).
 */
import type { EmailAdapter, EmailMessage } from "@absolutejs/dispatch";

/**
 * Minimal subset of Postmark's `ServerClient` we use. Declaring it
 * locally keeps `postmark` a true peer dep — types aren't required at
 * compile time.
 */
export type PostmarkClientLike = {
  sendEmail: (params: {
    From: string;
    To: string;
    Subject: string;
    TextBody?: string;
    HtmlBody?: string;
    ReplyTo?: string;
    Cc?: string;
    Bcc?: string;
    Headers?: Array<{ Name: string; Value: string }>;
    Tag?: string;
    Metadata?: Record<string, string>;
    MessageStream?: string;
  }) => Promise<{
    MessageID?: string;
    SubmittedAt?: string;
    To?: string;
    ErrorCode?: number;
    Message?: string;
  }>;
};

export type CreatePostmarkAdapterOptions = {
  /** The Postmark client (`new ServerClient(serverToken)`). */
  client: PostmarkClientLike;
  /**
   * Default `From` address. Postmark REQUIRES `From`; if neither the
   * message nor this default is set, the adapter throws.
   */
  defaultFrom?: string;
  /**
   * Postmark message stream. Postmark separates "transactional" and
   * "broadcast" streams; default is `'outbound'` (transactional).
   * Override to send to a broadcast stream when appropriate.
   */
  messageStream?: string;
  /**
   * Map `EmailMessage.metadata` to Postmark's `Metadata` (a string→
   * string map). Default: passes through string-valued entries
   * (Postmark Metadata values must be strings).
   *
   * Also extracts a `tag` field from metadata into Postmark's `Tag`
   * (a single string per message, used for segmenting analytics).
   */
  mapMetadata?: (metadata: Record<string, unknown>) => {
    Metadata?: Record<string, string>;
    Tag?: string;
  };
};

/**
 * What a Postmark error code means for `@absolutejs/dispatch/health`, set as
 * `dispatchFailure` on the error the adapter throws. Codes not listed are left
 * to the status and text. https://postmarkapp.com/developer/api/overview#error-codes
 */
const POSTMARK_FAILURES: Readonly<Record<number, PostmarkFailureHint>> = {
  10: "credentials", // bad or missing server token
  300: "person", // invalid email request, usually the recipient's address
  400: "sender", // sender signature not found
  401: "sender", // sender signature not confirmed
  405: "allowance", // not allowed to send: out of credits or account held
  406: "person", // inactive recipient (bounced, complained or suppressed)
  412: "sender", // account pending approval
  429: "busy", // rate limited
};

export type PostmarkFailureHint =
  | "allowance"
  | "busy"
  | "credentials"
  | "person"
  | "sender";

/** A failed Postmark send. `code` is Postmark's ErrorCode; `dispatchFailure`
 *  tells Dispatch's health what it means. */
export class PostmarkSendError extends Error {
  readonly code: number | undefined;
  readonly dispatchFailure: PostmarkFailureHint | undefined;
  readonly status: number | undefined;
  constructor(input: {
    cause?: unknown;
    code: number | undefined;
    message: string;
    status: number | undefined;
  }) {
    super(
      input.code === undefined
        ? `[dispatch-postmark] ${input.message}`
        : `[dispatch-postmark] Postmark ErrorCode ${input.code}: ${input.message}`,
      input.cause === undefined ? undefined : { cause: input.cause },
    );
    this.name = "PostmarkSendError";
    this.code = input.code;
    this.status = input.status;
    this.dispatchFailure =
      input.code === undefined ? undefined : POSTMARK_FAILURES[input.code];
  }
}

const numberField = (value: unknown, name: string) => {
  const field = value instanceof Object ? Reflect.get(value, name) : undefined;

  return typeof field === "number" && Number.isFinite(field)
    ? field
    : undefined;
};

/** Postmark's client throws its own errors: `code` is the ErrorCode and
 *  `statusCode` the HTTP status. Anything else (a network failure) keeps its
 *  own name and text so Dispatch still sees it as unreachable. */
const postmarkClientError = (error: unknown) => {
  const code = numberField(error, "code");
  const status = numberField(error, "statusCode");
  if (code === undefined && status === undefined) return error;

  return new PostmarkSendError({
    cause: error,
    code,
    message: error instanceof Error ? error.message : String(error),
    status,
  });
};

const arrayOrUndefined = (
  value: string | ReadonlyArray<string> | undefined,
): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;
  return value.join(",");
};

const headersToPostmark = (
  headers: Record<string, string> | undefined,
): Array<{ Name: string; Value: string }> | undefined => {
  if (headers === undefined) return undefined;
  const entries = Object.entries(headers);
  if (entries.length === 0) return undefined;
  return entries.map(([Name, Value]) => ({ Name, Value }));
};

const defaultMapMetadata = (
  metadata: Record<string, unknown>,
): { Metadata?: Record<string, string>; Tag?: string } => {
  const Metadata: Record<string, string> = {};
  let Tag: string | undefined;
  for (const [name, value] of Object.entries(metadata)) {
    if (typeof value !== "string") continue;
    if (name === "tag") {
      Tag = value;
    } else {
      Metadata[name] = value;
    }
  }
  return {
    ...(Object.keys(Metadata).length > 0 ? { Metadata } : {}),
    ...(Tag !== undefined ? { Tag } : {}),
  };
};

export const createPostmarkAdapter = (
  options: CreatePostmarkAdapterOptions,
): EmailAdapter => {
  const { client } = options;
  const messageStream = options.messageStream;
  const mapMetadata = options.mapMetadata ?? defaultMapMetadata;

  return {
    name: "postmark",
    send: async (message: EmailMessage) => {
      const permit = consumeDispatchPermit(message, "postmark");
      const From = message.from ?? options.defaultFrom;
      if (From === undefined || From.trim().length === 0) {
        throw new Error(
          "[dispatch-postmark] no `From` address — Postmark requires one. " +
            "Pass `message.from` per send, or `createPostmarkAdapter({ defaultFrom })`.",
        );
      }
      const To = arrayOrUndefined(message.to) ?? "";
      const meta =
        message.metadata !== undefined ? mapMetadata(message.metadata) : {};
      await recheckDispatchPermit(permit);
      const response = await client
        .sendEmail({
          From,
          Subject: message.subject,
          To,
          ...(message.text !== undefined ? { TextBody: message.text } : {}),
          ...(message.html !== undefined ? { HtmlBody: message.html } : {}),
          ...(message.replyTo !== undefined
            ? { ReplyTo: message.replyTo }
            : {}),
          ...(arrayOrUndefined(message.cc) !== undefined
            ? { Cc: arrayOrUndefined(message.cc)! }
            : {}),
          ...(arrayOrUndefined(message.bcc) !== undefined
            ? { Bcc: arrayOrUndefined(message.bcc)! }
            : {}),
          ...(headersToPostmark(message.headers) !== undefined
            ? { Headers: headersToPostmark(message.headers)! }
            : {}),
          ...(meta.Metadata !== undefined ? { Metadata: meta.Metadata } : {}),
          ...(meta.Tag !== undefined ? { Tag: meta.Tag } : {}),
          ...(messageStream !== undefined
            ? { MessageStream: messageStream }
            : {}),
        })
        .catch((error: unknown) => {
          throw postmarkClientError(error);
        });
      if (response.ErrorCode !== undefined && response.ErrorCode !== 0) {
        throw new PostmarkSendError({
          code: response.ErrorCode,
          message: response.Message ?? "(no message)",
          status: undefined,
        });
      }
      return {
        at: Date.now(),
        ...(response.MessageID !== undefined ? { id: response.MessageID } : {}),
        provider: "postmark",
      };
    },
  };
};
