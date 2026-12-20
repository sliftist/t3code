import { readHashParams } from "@t3tools/shared/remote";

import { isLoopbackHostname } from "../environments/primary/target";

/** A one-time code for one machine. `host` is null for the machine that serves the page. */
export interface DeviceInviteMachine {
  readonly host: string | null;
  readonly token: string;
}

const ADD_PARAM = "add";
const OWN_HOST = ".";
const MAX_MACHINES = 100;

function httpOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** Whether other devices can reach this address: not one that only means "this machine". */
export function reachableOrigin(value: string | null | undefined): string | null {
  const origin = value ? httpOrigin(value) : null;
  return origin === null || isLoopbackHostname(new URL(origin).hostname) ? null : origin;
}

/**
 * The link a device opens to connect to these machines on the page at `pageOrigin`. The codes stay
 * in the hash, which browsers do not send to the server.
 */
export function buildDeviceInviteUrl(
  pageOrigin: string,
  machines: ReadonlyArray<DeviceInviteMachine>,
): string {
  const url = new URL("/pair", pageOrigin);
  url.hash = new URLSearchParams(
    machines.map(({ host, token }) => [ADD_PARAM, `${token}@${host ?? OWN_HOST}`]),
  ).toString();
  return url.toString();
}

/** The machines a device link names, or none when the address is not such a link. */
export function readDeviceInvite(url: URL): ReadonlyArray<DeviceInviteMachine> {
  if (url.pathname.replace(/\/+$/, "") !== "/pair") return [];
  return readHashParams(url)
    .getAll(ADD_PARAM)
    .slice(0, MAX_MACHINES)
    .flatMap((entry): ReadonlyArray<DeviceInviteMachine> => {
      const at = entry.indexOf("@");
      const token = entry.slice(0, Math.max(at, 0)).trim();
      const address = entry.slice(at + 1).trim();
      if (token === "") return [];
      if (address === OWN_HOST) return [{ host: null, token }];
      const host = httpOrigin(address);
      return host === null ? [] : [{ host, token }];
    });
}
