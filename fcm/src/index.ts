import { consumeDispatchPermit } from "@absolutejs/dispatch";
import type { PushAdapter, PushMessage } from "@absolutejs/dispatch";
import { GoogleAuth } from "google-auth-library";

const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const FCM_ORIGIN = "https://fcm.googleapis.com";

export type FcmFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export type GoogleAuthLike = {
  getClient: () => Promise<{
    getAccessToken: () => Promise<null | string | { token?: null | string }>;
  }>;
};

export type CreateFcmAdapterOptions = {
  projectId: string;
  auth?: GoogleAuthLike;
  credentials?: Record<string, unknown>;
  fetch?: FcmFetch;
  origin?: string;
};

export type FcmTargetType = "condition" | "token" | "topic";

export type FcmFailureHint =
  | "busy"
  | "credentials"
  | "down"
  | "person"
  | "refused";

/**
 * What an FCM error code means for `@absolutejs/dispatch/health`, set as
 * `dispatchFailure`. https://firebase.google.com/docs/reference/fcm/rest/v1/ErrorCode
 */
const FCM_FAILURES: Readonly<Record<string, FcmFailureHint>> = {
  INTERNAL: "down",
  PERMISSION_DENIED: "credentials",
  QUOTA_EXCEEDED: "busy",
  SENDER_ID_MISMATCH: "credentials", // the token belongs to another project
  THIRD_PARTY_AUTH_ERROR: "credentials", // the APNs or web push key on file
  UNAUTHENTICATED: "credentials",
  UNAVAILABLE: "down",
  UNREGISTERED: "person",
};

const fcmFailure = (
  code: string | undefined,
  message: string,
  status: number,
): FcmFailureHint | undefined => {
  const known = code === undefined ? undefined : FCM_FAILURES[code];
  if (known !== undefined) return known;
  // FCM answers a malformed or stale device token with INVALID_ARGUMENT, the
  // same code as a malformed message: only the text tells them apart.
  if (code === "INVALID_ARGUMENT")
    return /registration token|device token|\btoken\b.*not.*valid/iu.test(
      message,
    )
      ? "person"
      : "refused";
  if (status >= 500) return "down";

  return undefined;
};

export class FcmDispatchError extends Error {
  readonly code?: string;
  /** What `code` means for Dispatch's health (`@absolutejs/dispatch` 0.10.4+). */
  readonly dispatchFailure: FcmFailureHint | undefined;
  readonly status: number;

  constructor(input: { code?: string; message: string; status: number }) {
    super(input.message);
    this.name = "FcmDispatchError";
    this.code = input.code;
    this.dispatchFailure = fcmFailure(input.code, input.message, input.status);
    this.status = input.status;
  }
}

/** Google auth gave no access token: a credentials problem. */
export class FcmAuthError extends Error {
  readonly dispatchFailure = "credentials";
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "FcmAuthError";
  }
}

const stringValue = (key: string, value: unknown) => {
  if (typeof value === "string") return value;
  const encoded = JSON.stringify(value);
  if (encoded === undefined)
    throw new Error(`[dispatch-fcm] data value ${key} is not serializable`);

  return encoded;
};

const stringData = (data: Record<string, unknown> | undefined) =>
  data === undefined
    ? undefined
    : Object.fromEntries(
        Object.entries(data).map(([key, value]) => [
          key,
          stringValue(key, value),
        ]),
      );

const objectMetadata = (
  metadata: Record<string, unknown> | undefined,
  key: string,
): Record<string, unknown> | undefined => {
  const value = metadata?.[key];

  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
};

const targetFor = (message: PushMessage) => {
  const declared = message.metadata?.targetType;
  const targetType: FcmTargetType =
    declared === "condition" || declared === "topic" || declared === "token"
      ? declared
      : message.to.startsWith("/topics/")
        ? "topic"
        : "token";
  const value =
    targetType === "topic" && message.to.startsWith("/topics/")
      ? message.to.slice("/topics/".length)
      : message.to;

  return { [targetType]: value };
};

const portableData = (message: PushMessage) => ({
  ...(message.data ?? {}),
  ...(message.deepLink ? { absoluteDeepLink: message.deepLink } : {}),
  ...(message.actions?.length
    ? { absoluteActions: JSON.stringify(message.actions) }
    : {}),
});

const accessTokenFor = async (auth: GoogleAuthLike) => {
  const client = await auth.getClient();
  const result = await client.getAccessToken();
  const token = typeof result === "string" ? result : result?.token;
  if (!token)
    throw new FcmAuthError("[dispatch-fcm] Google auth returned no token");

  return token;
};

const responseError = async (response: Response) => {
  const payload = (await response.json().catch(() => ({}))) as {
    error?: {
      details?: Array<{ errorCode?: string }>;
      message?: string;
      status?: string;
    };
  };
  const detailCode = payload.error?.details?.find(
    (detail) => typeof detail.errorCode === "string",
  )?.errorCode;

  return new FcmDispatchError({
    ...((detailCode ?? payload.error?.status)
      ? { code: detailCode ?? payload.error?.status }
      : {}),
    message:
      payload.error?.message ??
      `[dispatch-fcm] FCM request failed with HTTP ${response.status}`,
    status: response.status,
  });
};

export const createFcmAdapter = (
  options: CreateFcmAdapterOptions,
): PushAdapter => {
  if (!options.projectId.trim())
    throw new Error("[dispatch-fcm] projectId is required");
  const auth =
    options.auth ??
    new GoogleAuth({
      ...(options.credentials ? { credentials: options.credentials } : {}),
      scopes: [FCM_SCOPE],
    });
  const request = options.fetch ?? fetch;
  const endpoint = `${options.origin ?? FCM_ORIGIN}/v1/projects/${encodeURIComponent(options.projectId)}/messages:send`;

  return {
    name: "fcm",
    send: async (message) => {
      consumeDispatchPermit(message, "fcm");
      const accessToken = await accessTokenFor(auth);
      const notification =
        message.title === undefined
          ? { body: message.body }
          : { body: message.body, title: message.title };
      const data = stringData(portableData(message));
      const declaredAndroid = objectMetadata(message.metadata, "android");
      const android =
        message.sound || message.deepLink
          ? {
              ...(declaredAndroid ?? {}),
              notification: {
                ...((declaredAndroid?.notification as Record<
                  string,
                  unknown
                >) ?? {}),
                ...(message.deepLink ? { click_action: message.deepLink } : {}),
                ...(message.sound ? { sound: message.sound } : {}),
              },
            }
          : declaredAndroid;
      const apns = objectMetadata(message.metadata, "apns");
      const declaredWebpush = objectMetadata(message.metadata, "webpush");
      const webpush = message.deepLink
        ? {
            ...(declaredWebpush ?? {}),
            fcm_options: {
              ...((declaredWebpush?.fcm_options as Record<string, unknown>) ??
                {}),
              link: message.deepLink,
            },
          }
        : declaredWebpush;
      const response = await request(endpoint, {
        body: JSON.stringify({
          message: {
            ...targetFor(message),
            ...(android ? { android } : {}),
            ...(apns ? { apns } : {}),
            ...(data ? { data } : {}),
            notification,
            ...(webpush ? { webpush } : {}),
          },
          ...(message.metadata?.validateOnly === true
            ? { validate_only: true }
            : {}),
        }),
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json; charset=utf-8",
        },
        method: "POST",
        redirect: "error",
      });
      if (!response.ok) throw await responseError(response);
      const result = (await response.json()) as { name?: string };

      return {
        at: Date.now(),
        ...(result.name ? { id: result.name } : {}),
        provider: "fcm",
      };
    },
  };
};
