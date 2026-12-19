/**
 * Single Ad Visibility Gate (Pure Core Logic)
 *
 * State Invariants:
 * - Every ad slot in the UI MUST pass through `shouldRenderAdSlots()`.
 * - Returns `false` whenever `ADS_ENABLED=false`, `AD_PROVIDER='none'`, or the signed-in user holds an ad-free entitlement (`isAdFree === true` or `planTier !== 'free'`).
 *
 * Ownership & Boundaries:
 * - Pure function with zero DOM or React coupling; shared by layout frame and `<AdSlot />`.
 *
 * Concurrency & Performance:
 * - O(1) synchronous check.
 *
 * Non-Goals / Anti-Patterns:
 * - Never scatter ad-free checks across individual provider adapters or page components.
 */

import type { AuthUser, PublicAdConfig } from '../../../shared/types';

export function shouldRenderAdSlots(
  adConfig: PublicAdConfig | null | undefined,
  user: Pick<AuthUser, 'isAdFree' | 'planTier'> | null | undefined,
): boolean {
  if (!adConfig || !adConfig.enabled) return false;
  if (adConfig.provider === 'none') return false;
  if (user && (user.isAdFree || user.planTier !== 'free')) return false;
  return true;
}
