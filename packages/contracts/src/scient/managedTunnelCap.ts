/**
 * The managed tunnel cap. The relay enforces it (`ManagedTunnelLimits`) and apps show it with
 * the T3 Chat plan that would raise it, so both read this one calculation. Scient's relay
 * configures its default cap, which can be at or above a plan's own limit: a plan only ever
 * raises the cap, and an upgrade that would not raise it is never suggested.
 */
import {
  DEFAULT_MANAGED_TUNNEL_LIMIT,
  T3CHAT_PLAN_TUNNEL_LIMITS,
  type RelayT3ChatLinkResponse,
  type RelayT3ChatPlan,
} from "../relay.ts";

export type ManagedTunnelPaidPlan = keyof typeof T3CHAT_PLAN_TUNNEL_LIMITS;

// Cheapest first, so a suggestion names the smallest plan that helps.
const PAID_PLANS: ReadonlyArray<ManagedTunnelPaidPlan> = ["pro", "premier"];

export interface ManagedTunnelCapInput {
  /** The account's manual cap. It is exact: it replaces the default and any plan. */
  readonly override: number | null;
  /** The relay's configured default cap. */
  readonly defaultLimit: number;
  /** False when the relay doesn't offer T3 Chat, so no plan counts. */
  readonly t3ChatAvailable: boolean;
  /** The linked T3 Chat plan; null when unlinked or the relay couldn't read it. */
  readonly plan: RelayT3ChatPlan | null;
}

/** The tunnels a T3 Chat plan allows by itself. Free, unlinked and unreadable plans add none. */
function t3ChatPlanTunnelLimit(plan: RelayT3ChatPlan | null): number {
  return plan === "pro" || plan === "premier" ? T3CHAT_PLAN_TUNNEL_LIMITS[plan] : 0;
}

/** The cap the relay enforces: an override is exact, otherwise a plan only raises the default. */
export function managedTunnelLimit(input: ManagedTunnelCapInput): number {
  if (input.override !== null) return input.override;
  if (!input.t3ChatAvailable) return input.defaultLimit;
  return Math.max(input.defaultLimit, t3ChatPlanTunnelLimit(input.plan));
}

/** How the account can raise its cap: link T3 Chat, or move to a plan. Null when nothing would. */
export type ManagedTunnelUpgrade = "link" | ManagedTunnelPaidPlan | null;

export interface ManagedTunnelCap {
  readonly limit: number;
  readonly upgrade: ManagedTunnelUpgrade;
  /** The paid plans that would raise this cap, cheapest first; empty when `upgrade` is null. */
  readonly raisingPlans: ReadonlyArray<ManagedTunnelPaidPlan>;
}

export function managedTunnelCap(input: ManagedTunnelCapInput): ManagedTunnelCap {
  const limit = managedTunnelLimit(input);
  // An override or a relay without T3 Chat leaves every plan at the same cap, so none is listed.
  const raisingPlans = PAID_PLANS.filter((plan) => managedTunnelLimit({ ...input, plan }) > limit);
  const upgrade: ManagedTunnelUpgrade =
    raisingPlans.length === 0 ? null : input.plan === null ? "link" : (raisingPlans[0] ?? null);
  return { limit, upgrade, raisingPlans };
}

/** The cap as an app reads it from the relay's T3 Chat link response. */
export function reportedManagedTunnelCap(response: RelayT3ChatLinkResponse): ManagedTunnelCap {
  return managedTunnelCap({
    override: response.maxTunnelsOverride ?? null,
    // Relays that predate the configured default report none and enforce the contract's.
    defaultLimit: response.defaultMaxTunnels ?? DEFAULT_MANAGED_TUNNEL_LIMIT,
    t3ChatAvailable: response.available,
    plan: response.link?.plan ?? null,
  });
}
