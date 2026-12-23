import {
  consumeNativePushPermit,
  consumeDispatchPermit,
} from "@absolutejs/dispatch";
import { createPrivateKey, sign } from "node:crypto";
import { connect, type ClientHttp2Session } from "node:http2";
import type { PushAdapter } from "@absolutejs/dispatch";

const PRODUCTION_ORIGIN = "https://api.push.apple.com";
const SANDBOX_ORIGIN = "https://api.development.push.apple.com";
const TOKEN_REFRESH_SECONDS = 50 * 60;
const MAX_PAYLOAD_BYTES = 4_096;

export type ApnsTransportRequest = {
  headers: Record<string, string>;
  origin: string;
  path: string;
  payload: string;
};

export type ApnsTransportResponse = {
  body: string;
  headers: Record<string, string | undefined>;
  status: number;
};

export type ApnsTransport = {
  close?: () => void;
  send: (request: ApnsTransportRequest) => Promise<ApnsTransportResponse>;
};

export type CreateApnsAdapterOptions = {
  synthetic?: true;
  bundleId: string;
  keyId: string;
  privateKey: string;
  teamId: string;
  environment?: "production" | "sandbox";
  transport?: ApnsTransport;
  clock?: () => number;
};

export type ApnsAdapter = PushAdapter & { dispose: () => void };

export type ApnsFailureHint =
  | "busy"
  | "credentials"
  | "down"
  | "person"
  | "refused"
  | "timeout";

/**
 * What an APNs `reason` means for `@absolutejs/dispatch/health`, set as
 * `dispatchFailure`. Unlisted reasons are left to the status and text.
 * https://developer.apple.com/documentation/usernotifications/handling-notification-responses-from-apns
 */
const APNS_FAILURES: Readonly<Record<string, ApnsFailureHint>> = {
  BadCertificate: "credentials",
  BadCertificateEnvironment: "credentials",
  BadCollapseId: "refused",
  BadDeviceToken: "person",
  BadEnvironmentKeyInToken: "credentials",
  BadExpirationDate: "refused",
  BadMessageId: "refused",
  BadPath: "refused",
  BadPriority: "refused",
  BadTopic: "credentials", // the app's bundle topic is wrong for its key
  DeviceTokenNotForTopic: "person", // this device belongs to another app
  DuplicateHeaders: "refused",
  ExpiredProviderToken: "credentials",
  ExpiredToken: "person",
  Forbidden: "credentials",
  IdleTimeout: "timeout",
  InternalServerError: "down",
  InvalidProviderToken: "credentials",
  InvalidPushType: "refused",
  MethodNotAllowed: "refused",
  MissingDeviceToken: "refused",
  MissingProviderToken: "credentials",
  MissingTopic: "credentials",
  PayloadEmpty: "refused",
  PayloadTooLarge: "refused",
  ServiceUnavailable: "down",
  Shutdown: "down",
  TooManyProviderTokenUpdates: "busy",
  TooManyRequests: "busy",
  TopicDisallowed: "credentials",
  Unregistered: "person",
};

export class ApnsDispatchError extends Error {
  readonly apnsId?: string;
  /** What `reason` means for Dispatch's health (`@absolutejs/dispatch` 0.10.4+). */
  readonly dispatchFailure: ApnsFailureHint | undefined;
  readonly reason?: string;
  readonly status: number;
  readonly timestamp?: number;

  constructor(input: {
    apnsId?: string;
    message: string;
    reason?: string;
    status: number;
    timestamp?: number;
  }) {
    super(input.message);
    this.name = "ApnsDispatchError";
    this.apnsId = input.apnsId;
    this.reason = input.reason;
    this.dispatchFailure =
      input.reason === undefined
        ? input.status >= 500
          ? "down"
          : undefined
        : (APNS_FAILURES[input.reason] ??
          (input.status >= 500 ? "down" : undefined));
    this.status = input.status;
    this.timestamp = input.timestamp;
  }
}

/** The `.p8` key could not sign a provider token: a credentials problem, so
 *  Dispatch's health fails at once instead of after three generic errors. */
export class ApnsProviderKeyError extends Error {
  readonly dispatchFailure = "credentials";
  constructor(cause: unknown) {
    super(
      "[dispatch-apns] the .p8 private key could not sign a provider token",
      { cause },
    );
    this.name = "ApnsProviderKeyError";
  }
}

const base64Url = (value: string | Uint8Array) =>
  Buffer.from(value).toString("base64url");

export const createApnsProviderToken = (input: {
  issuedAt: number;
  keyId: string;
  privateKey: string;
  teamId: string;
}) => {
  const header = base64Url(JSON.stringify({ alg: "ES256", kid: input.keyId }));
  const claims = base64Url(
    JSON.stringify({ iat: input.issuedAt, iss: input.teamId }),
  );
  const unsigned = `${header}.${claims}`;
  const signature = sign("sha256", Buffer.from(unsigned), {
    dsaEncoding: "ieee-p1363",
    key: createPrivateKey(input.privateKey),
  });

  return `${unsigned}.${base64Url(signature)}`;
};

const headerStrings = (headers: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [
      key,
      Array.isArray(value)
        ? value.join(",")
        : value === undefined
          ? undefined
          : String(value),
    ]),
  );

const createApnsHttp2Transport = (): ApnsTransport => {
  const sessions = new Map<string, ClientHttp2Session>();
  const sessionFor = (origin: string) => {
    const existing = sessions.get(origin);
    if (existing && !existing.closed && !existing.destroyed) return existing;
    const session = connect(origin);
    session.once("close", () => {
      if (sessions.get(origin) === session) sessions.delete(origin);
    });
    session.on("error", () => {
      if (sessions.get(origin) === session) sessions.delete(origin);
    });
    session.once("goaway", () => session.close());
    sessions.set(origin, session);

    return session;
  };

  return {
    close: () => {
      for (const session of sessions.values()) session.close();
      sessions.clear();
    },
    send: (request) =>
      new Promise((resolve, reject) => {
        const stream = sessionFor(request.origin).request({
          ":method": "POST",
          ":path": request.path,
          ...request.headers,
        });
        let body = "";
        let responseHeaders: Record<string, unknown> = {};
        const stop = () => {
          reject(Error("APNs response unavailable"));
          stream.destroy();
        };
        const timer = setTimeout(stop, 10000);
        stream.once("close", () => {
          clearTimeout(timer);
          reject(Error("APNs response closed"));
        });
        stream.once("aborted", stop);
        let size = 0,
          records = 0;
        stream.setEncoding("utf8");
        stream.on("response", (headers) => {
          responseHeaders = headers;
        });
        stream.on("data", (chunk: string) => {
          size += Buffer.byteLength(chunk);
          if (size > 65536 || ++records > 1024) {
            stop();
            return;
          }
          body += chunk;
        });
        stream.once("error", reject);
        stream.once("end", () => {
          clearTimeout(timer);
          const headers = headerStrings(responseHeaders);
          resolve({
            body,
            headers,
            status: Number(responseHeaders[":status"] ?? 0),
          });
        });
        stream.end(request.payload);
      }),
  };
};

const numberMetadata = (
  metadata: Record<string, unknown> | undefined,
  key: string,
) => {
  const value = metadata?.[key];

  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
};

const stringMetadata = (
  metadata: Record<string, unknown> | undefined,
  key: string,
) => {
  const value = metadata?.[key];

  return typeof value === "string" && value ? value : undefined;
};

const responseError = (response: ApnsTransportResponse) => {
  let payload: { reason?: string; timestamp?: number } = {};
  try {
    payload = JSON.parse(response.body) as typeof payload;
  } catch {
    payload = {};
  }
  const apnsId = response.headers["apns-id"];

  return new ApnsDispatchError({
    ...(apnsId ? { apnsId } : {}),
    message: payload.reason
      ? `[dispatch-apns] ${payload.reason}`
      : `[dispatch-apns] APNs request failed with HTTP ${response.status}`,
    ...(payload.reason ? { reason: payload.reason } : {}),
    status: response.status,
    ...(payload.timestamp ? { timestamp: payload.timestamp } : {}),
  });
};

export const createApnsAdapter = (
  options: CreateApnsAdapterOptions,
): ApnsAdapter => {
  options = { ...options };
  const synthetic = options.synthetic === true;
  if (
    synthetic
      ? !options.transport
      : options.clock !== undefined || options.transport !== undefined
  )
    throw Error("APNs transports require explicit offline fixtures");
  if (
    ![undefined, "sandbox", "production"].includes(options.environment) ||
    ![options.teamId, options.bundleId, options.keyId].every(
      (x) => typeof x === "string" && /^[a-zA-Z0-9_.-]+$/.test(x),
    )
  )
    throw Error("Invalid APNs configuration");
  const nativeRoute =
    "apns:" +
    options.teamId +
    ":" +
    options.bundleId +
    ":" +
    (options.environment ?? "production");
  for (const [name, value] of Object.entries({
    bundleId: options.bundleId,
    keyId: options.keyId,
    privateKey: options.privateKey,
    teamId: options.teamId,
  }))
    if (!value.trim()) throw new Error(`[dispatch-apns] ${name} is required`);
  const transport = options.transport ?? createApnsHttp2Transport();
  const clock = options.clock ?? Date.now;
  const origin =
    options.environment === "sandbox" ? SANDBOX_ORIGIN : PRODUCTION_ORIGIN;
  let cachedToken: { issuedAt: number; value: string } | undefined;
  const providerToken = () => {
    const issuedAt = Math.floor(clock() / 1_000);
    if (cachedToken && issuedAt - cachedToken.issuedAt < TOKEN_REFRESH_SECONDS)
      return cachedToken.value;
    let value: string;
    try {
      value = createApnsProviderToken({
        issuedAt,
        keyId: options.keyId,
        privateKey: options.privateKey,
        teamId: options.teamId,
      });
    } catch (error) {
      throw new ApnsProviderKeyError(error);
    }
    cachedToken = { issuedAt, value };

    return cachedToken.value;
  };

  return {
    dispose: () => transport.close?.(),
    name: "apns",
    nativeRoute,
    send: async (message) => {
      const permit = synthetic
        ? undefined
        : consumeNativePushPermit(message, "apns", nativeRoute);
      if (synthetic) consumeDispatchPermit(message, "apns");
      if (
        permit &&
        (message.metadata?.id !== undefined || !/^[a-f0-9]+$/i.test(message.to))
      )
        throw Error("APNs native target invalid");
      const metadata = message.metadata;
      const contentAvailable = metadata?.contentAvailable === true;
      const mutableContent = metadata?.mutableContent === true;
      const pushType =
        stringMetadata(metadata, "pushType") ??
        (contentAvailable ? "background" : "alert");
      const priority =
        numberMetadata(metadata, "priority") ??
        (pushType === "background" ? 5 : 10);
      if (priority !== 5 && priority !== 10)
        throw new Error("[dispatch-apns] priority must be 5 or 10");
      const aps = {
        ...(pushType === "background"
          ? {}
          : {
              alert:
                message.title === undefined
                  ? { body: message.body }
                  : { body: message.body, title: message.title },
            }),
        ...(message.badge !== undefined ||
        numberMetadata(metadata, "badge") !== undefined
          ? { badge: message.badge ?? numberMetadata(metadata, "badge") }
          : {}),
        ...(stringMetadata(metadata, "category")
          ? { category: stringMetadata(metadata, "category") }
          : {}),
        ...(contentAvailable ? { "content-available": 1 } : {}),
        ...(mutableContent ? { "mutable-content": 1 } : {}),
        ...(message.sound || stringMetadata(metadata, "sound")
          ? { sound: message.sound ?? stringMetadata(metadata, "sound") }
          : {}),
        ...(stringMetadata(metadata, "threadId")
          ? { "thread-id": stringMetadata(metadata, "threadId") }
          : {}),
      };
      const payload = JSON.stringify({
        ...(message.data ?? {}),
        ...(message.actions?.length
          ? { absoluteActions: message.actions }
          : {}),
        ...(message.deepLink ? { absoluteDeepLink: message.deepLink } : {}),
        ...(permit ? { absolutePushReceipt: permit.key } : {}),
        aps,
      });
      if (Buffer.byteLength(payload) > MAX_PAYLOAD_BYTES)
        throw new Error(
          `[dispatch-apns] payload exceeds ${MAX_PAYLOAD_BYTES} bytes`,
        );
      const wire: ApnsTransportRequest = {
        headers: {
          authorization: `bearer ${providerToken()}`,
          "apns-priority": String(priority),
          "apns-push-type": pushType,
          "apns-topic": options.bundleId,
          ...(permit ? { "apns-id": permit.uuid } : {}),
          ...(stringMetadata(metadata, "collapseId")
            ? { "apns-collapse-id": stringMetadata(metadata, "collapseId")! }
            : {}),
          ...(numberMetadata(metadata, "expiration") !== undefined
            ? {
                "apns-expiration": String(
                  numberMetadata(metadata, "expiration"),
                ),
              }
            : {}),
          ...(stringMetadata(metadata, "id")
            ? { "apns-id": stringMetadata(metadata, "id")! }
            : {}),
        },
        origin,
        path: `/3/device/${encodeURIComponent(message.to)}`,
        payload,
      };
      if (permit)
        return permit.dispatch(async () => {
          const r = await transport.send(wire);
          const id = r.headers["apns-id"];
          if (!id) throw Error("Missing APNs ID");
          if (r.status === 200 && r.body === "") return { status: 200, id };
          if (r.status !== 410) throw Error("APNs acceptance unavailable");
          const { reason, timestamp } = JSON.parse(r.body);
          return { id, status: 410, reason, timestamp };
        });
      const response = await transport.send(wire);
      if (response.status !== 200) throw responseError(response);

      return {
        at: clock(),
        ...(response.headers["apns-id"]
          ? { id: response.headers["apns-id"] }
          : {}),
        provider: "apns",
      };
    },
  };
};
