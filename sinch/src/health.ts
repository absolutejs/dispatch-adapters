/**
 * `@absolutejs/dispatch-sinch/health` — a health check of the Sinch setup
 * that sending alone can't see, for `@absolutejs/health`. Sending itself is
 * watched by `@absolutejs/dispatch/health`; this asks Sinch whether the
 * Conversation app still has its channels active and its webhook registered,
 * signed and subscribed. Without them sends may still go out, but delivery
 * receipts, replies and opt-outs stop arriving, and nothing fails.
 *
 *   const checker = createHealthChecker({
 *     checks: [
 *       createSinchReadinessHealthCheck({
 *         appId, client, requiredTransports: ["sms"], webhookUrl,
 *       }),
 *     ],
 *   });
 *
 * Sinch is asked at most once per `cacheMs` (default 10 min), however often
 * the check runs.
 */
import type {
  CheckResult,
  HealthCheckDefinition,
  HealthDescription,
} from "@absolutejs/health";
import type { SinchTransport } from "./adapter";
import {
  inspectSinchMessagingReadiness,
  type SinchReadinessCheck,
  type SinchReadinessClientLike,
} from "./readiness";

const MINUTE = 60_000;
const SOURCE = "@absolutejs/dispatch-sinch";

/* The parts of the readiness report Sinch itself answers; the rest are the
 * team's own launch attestations, which don't change while the app runs. */
const LIVE = new Set([
  "application-binding",
  "capability-callback",
  "channel-credentials",
  "signed-webhooks",
  "webhook-binding",
  "webhook-triggers",
]);

export type SinchReadinessHealthOptions = {
  appId: string;
  client: SinchReadinessClientLike;
  requiredTransports: ReadonlyArray<SinchTransport>;
  requireCapabilityCallbacks?: boolean;
  /** The webhook URL registered with Sinch for this app. */
  webhookUrl: string;
  /** How long an answer from Sinch is kept. Default 10 min; a failed read is
   *  kept 1 min. */
  cacheMs?: number;
  /** Default `"sinch_readiness"`. */
  name?: string;
  /** Change its title, impact, audience, group or summary. */
  describe?: Partial<HealthDescription>;
  /** Clock, for tests. */
  now?: () => number;
};

const credentialsRefused = (error: unknown) => {
  const status =
    error instanceof Object ? Reflect.get(error, "statusCode") : undefined;
  return (
    status === 401 ||
    status === 403 ||
    (error instanceof Error &&
      /did not return an access_token|unauthori[sz]ed|forbidden/iu.test(
        error.message,
      ))
  );
};

const judge = (checks: SinchReadinessCheck[]): CheckResult => {
  const live = checks.filter(({ id }) => LIVE.has(id));
  const failing = live.filter(({ status }) => status !== "pass");
  const observed = { failing: failing.map(({ id }) => id) };
  if (failing.length === 0)
    return {
      message: "Sinch has the app's channels and webhook set up",
      observed,
      status: "pass",
    };
  return {
    message: `Sinch setup is incomplete: ${failing
      .map(({ detail }) => detail.charAt(0).toLowerCase() + detail.slice(1))
      .join("; ")}`,
    observed,
    status: "fail",
  };
};

export const createSinchReadinessHealthCheck = (
  options: SinchReadinessHealthOptions,
): HealthCheckDefinition => {
  const now = options.now ?? Date.now;
  const cacheMs = options.cacheMs ?? 10 * MINUTE;
  let cached: { at: number; keepMs: number; result: Promise<CheckResult> } = {
    at: Number.NEGATIVE_INFINITY,
    keepMs: 0,
    result: Promise.resolve({ status: "pass" }),
  };

  const ask = async (): Promise<CheckResult> => {
    try {
      const report = await inspectSinchMessagingReadiness({
        appId: options.appId,
        // Launch attestations are left out of the verdict.
        assertions: {
          carrierRegistrationApproved: true,
          consentPolicyInstalled: true,
          durableInboxInstalled: true,
          optOutWorkflowTested: true,
          retentionPolicyReviewed: true,
        },
        client: options.client,
        requiredTransports: options.requiredTransports,
        ...(options.requireCapabilityCallbacks === undefined
          ? {}
          : { requireCapabilityCallbacks: options.requireCapabilityCallbacks }),
        webhookUrl: options.webhookUrl,
      });
      return judge(report.checks);
    } catch (error) {
      cached.keepMs = Math.min(cacheMs, MINUTE);
      if (credentialsRefused(error))
        return {
          message: "Sinch refuses the app's credentials",
          observed: { failing: ["credentials"] },
          status: "fail",
        };
      return {
        message: "Can't read the Sinch setup right now",
        observed: { failing: [] },
        status: "warn",
      };
    }
  };

  return {
    check: () => {
      const at = now();
      if (at - cached.at >= cached.keepMs) {
        cached = { at, keepMs: cacheMs, result: Promise.resolve().then(ask) };
      }
      return cached.result;
    },
    describe: {
      impact: "degraded",
      summary:
        "Whether Sinch still has the app's channels active and its webhook registered, signed and subscribed. When it fails, delivery receipts, replies and opt-outs stop arriving.",
      title: "Sinch setup",
      ...options.describe,
      audience: options.describe?.audience ?? "team",
      source: SOURCE,
    },
    kind: "readiness",
    name: options.name ?? "sinch_readiness",
    timeoutMs: 10_000,
  };
};
