import { getKstTimestamp } from "../../shared/renewal-dates.ts";
import type { MailSwitches } from "../scheduler/notice-plan.ts";

/** N06: two switches, both off by default. The *At fields record when each was turned on (KST). */
export interface SwitchSettings {
  customerEnabled: boolean;
  internalEnabled: boolean;
  customerEnabledAt: string | null;
  internalEnabledAt: string | null;
}

export const switchesOff: SwitchSettings = Object.freeze({
  customerEnabled: false, internalEnabled: false, customerEnabledAt: null, internalEnabledAt: null,
});

const isTimestamp = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value);

// N06: a switch counts as on only with the time it was turned on. The old single "enabled" flag reads as off.
export function readSwitches(stored: Record<string, unknown>): SwitchSettings {
  const customer = stored.customerEnabled === true && isTimestamp(stored.customerEnabledAt);
  const internal = stored.internalEnabled === true && isTimestamp(stored.internalEnabledAt);
  return {
    customerEnabled: customer, customerEnabledAt: customer ? stored.customerEnabledAt as string : null,
    internalEnabled: internal, internalEnabledAt: internal ? stored.internalEnabledAt as string : null,
  };
}

// N06: keep the original time while a switch stays on; turning it on again starts from now.
export function nextSwitches(
  input: { customerEnabled?: unknown; internalEnabled?: unknown },
  previous: SwitchSettings,
  now: Date,
): SwitchSettings {
  const at = (flag: unknown, was: boolean, since: string | null) =>
    flag !== true ? null : was && since ? since : getKstTimestamp(now);
  const customerEnabledAt = at(input.customerEnabled, previous.customerEnabled, previous.customerEnabledAt);
  const internalEnabledAt = at(input.internalEnabled, previous.internalEnabled, previous.internalEnabledAt);
  return {
    customerEnabled: customerEnabledAt !== null, customerEnabledAt,
    internalEnabled: internalEnabledAt !== null, internalEnabledAt,
  };
}

export function switchesOf(settings: SwitchSettings): MailSwitches {
  return {
    customer: settings.customerEnabled ? settings.customerEnabledAt : null,
    internal: settings.internalEnabled ? settings.internalEnabledAt : null,
  };
}
