// Provider wire-format fixtures use injected offline clients. Exercise real
// Dispatch permits in a separate process without this module mock.
import { mock } from "bun:test";
import * as dispatch from "@absolutejs/dispatch";
const api = { ...dispatch };
mock.module("@absolutejs/dispatch", () => ({
  ...api,
  consumeDispatchPermit: () => {},
  recheckDispatchPermit: async () => {},
}));
export const effectProtection: dispatch.DispatchProtection = {
  tenant: "tenant-a",
  account: "fixtures",
  cutover: "fixture",
  ledger: { durable: true, execute: (_, run) => run("fixture") },
  authorize: async () => true,
  preferences: { verify: async () => true },
  retriesDisabled: async () => true,
  verifyAcceptance: async () => true,
  approve: async ({ tenant, account, businessKey, fingerprint }) => ({
    tenant,
    account,
    businessKey,
    fingerprint,
    authorizationId: crypto.randomUUID(),
    expiresAt: Date.now() + 30000,
  }),
};
