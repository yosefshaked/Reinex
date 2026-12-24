/**
 * An HMO authorization amount on screen (stage 7 S5): an amount typed on the authorization is its own;
 * an empty field follows the track, whose amount on each lesson's date applies
 * (api/_shared/hmo-track-prices.js). `trackAmount` is the track's amount today, in agorot.
 */
import { toAgorot } from '../../../lib/currency.js';

/** The value a form sends for an amount field: agorot, or null for "follows the track". */
export function authorizationAmountForSave(input) {
  if (input === null || input === undefined || String(input).trim() === '') return null;
  const agorot = toAgorot(input);
  return Number.isFinite(agorot) && agorot >= 0 ? agorot : null;
}

/** The amount a form or a row shows: its own, otherwise the track's today, and which one it is. */
export function effectiveAuthorizationAmount(ownAgorot, trackAgorot) {
  if (ownAgorot !== null && ownAgorot !== undefined) return { amount: ownAgorot, followsTrack: false };
  if (trackAgorot !== null && trackAgorot !== undefined) return { amount: trackAgorot, followsTrack: true };
  return { amount: null, followsTrack: true };
}
