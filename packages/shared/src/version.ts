/**
 * The version every part of one Ascend release shares: the Service, the app it
 * serves, and the extension's manifest. A release bumps this one constant, and
 * the release workflow refuses a tag that does not match it, so a binary can
 * never be published under the wrong number.
 */
export const ASCEND_VERSION = "0.1.0";

/** How a client (the app or the extension) relates to the Service's release. */
export type VersionRelation = "same" | "client-newer" | "client-older" | "unknown";

/** Splits `1.2.3` or `v1.2.3-rc.1` into numbers, or `undefined` when it is not a version. */
export function parseVersion(version: string): [number, number, number] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version.trim());
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Orders two versions: negative when `a` is older, positive when newer, 0 when equal or unreadable. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return 0;
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * How a client relates to the Service. Only the major and minor numbers count:
 * a patch release fixes a bug without changing what the parts say to each
 * other, and the extension's store review can lag the Service by days, so
 * nagging about a patch would only teach people to ignore the message.
 */
export function relateVersions(serviceVersion: string, clientVersion: string): VersionRelation {
  const service = parseVersion(serviceVersion);
  const client = parseVersion(clientVersion);
  if (!service || !client) return "unknown";
  for (let index = 0; index < 2; index += 1) {
    const difference = (client[index] ?? 0) - (service[index] ?? 0);
    if (difference > 0) return "client-newer";
    if (difference < 0) return "client-older";
  }
  return "same";
}

/**
 * The plain-words message for a mismatch, or `undefined` when the two agree
 * (or a version is unreadable, which must never nag). A newer client means the
 * Service is the stale part, so it says to update the Service; an older client
 * means the Service moved on, so the client is what needs refreshing.
 */
export function versionMessage(
  serviceVersion: string,
  clientVersion: string,
  client: "app" | "extension",
): string | undefined {
  const relation = relateVersions(serviceVersion, clientVersion);
  if (relation === "client-newer") {
    return `Update the Service. This ${client} is version ${clientVersion} but the Service is ${serviceVersion}. Run "ascend update" in a terminal, then restart the Service.`;
  }
  if (relation === "client-older") {
    return client === "app"
      ? `Reload this tab. The Service is version ${serviceVersion} and this app is ${clientVersion}.`
      : `Update the extension. The Service is version ${serviceVersion} and this extension is ${clientVersion}.`;
  }
  return undefined;
}
