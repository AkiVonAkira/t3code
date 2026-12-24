import type { UsageLimitSourceConfig } from "@t3tools/contracts/settings";

const FORK_QUOTA_PATH = "/fork/t3-quota";
const FORK_QUOTA_REFRESH_TIMEOUT_MS = 20_000;

/** URLs of a route beside each enabled usage-limit source served by a cpaxi-style `/fork/t3-quota`. */
function forkQuotaRouteUrls(
  sources: Readonly<Record<string, UsageLimitSourceConfig>> | undefined,
  route: string,
): string[] {
  const urls = new Set<string>();
  for (const source of Object.values(sources ?? {})) {
    if (!source.enabled) continue;
    let url: URL;
    try {
      url = new URL(source.url);
    } catch {
      continue;
    }
    const path = url.pathname.replace(/\/+$/, "");
    if (!path.endsWith(FORK_QUOTA_PATH)) continue;
    url.pathname = `${path.slice(0, -FORK_QUOTA_PATH.length)}${route}`;
    url.search = "";
    url.hash = "";
    urls.add(url.toString());
  }
  return [...urls];
}

/** Refresh URLs for enabled usage-limit sources served by a cpaxi-style `/fork/t3-quota` route. */
export function forkQuotaRefreshUrls(
  sources: Readonly<Record<string, UsageLimitSourceConfig>> | undefined,
): string[] {
  return forkQuotaRouteUrls(sources, `${FORK_QUOTA_PATH}/refresh`);
}

/** Plan URLs (`/fork/t3-plans`) beside each enabled cpaxi-style quota source. */
export function forkPlanUrls(
  sources: Readonly<Record<string, UsageLimitSourceConfig>> | undefined,
): string[] {
  return forkQuotaRouteUrls(sources, "/fork/t3-plans");
}

/** Banked reset URLs (`/fork/t3-resets`) beside each enabled cpaxi-style quota source. */
export function forkResetUrls(
  sources: Readonly<Record<string, UsageLimitSourceConfig>> | undefined,
): string[] {
  return forkQuotaRouteUrls(sources, "/fork/t3-resets");
}

/**
 * Asks each source to read plan usage now, then runs `refresh`. The POST is opaque (no-cors), so
 * a source that is down or slow only delays the refresh, up to the timeout.
 */
export async function refreshWithForkQuota<T>(
  urls: ReadonlyArray<string>,
  refresh: () => Promise<T>,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  await Promise.all(
    urls.map((url) =>
      fetchImpl(url, {
        method: "POST",
        mode: "no-cors",
        cache: "no-store",
        signal: AbortSignal.timeout(FORK_QUOTA_REFRESH_TIMEOUT_MS),
      }).catch((error: unknown) => {
        console.debug("[usage] quota source refresh failed", url, error);
      }),
    ),
  );
  return refresh();
}
