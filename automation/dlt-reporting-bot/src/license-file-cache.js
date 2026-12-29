// Reuse one download of the large public license file across recovery steps
// in a single run. Kept in memory only.
export function createSharedLicenseFileFetch(fetchImpl = (...args) => globalThis.fetch(...args)) {
  let cached = null;
  return async (url, options) => {
    if (!cached) {
      cached = (async () => {
        const response = await fetchImpl(url, options);
        if (!response.ok || !response.body) {
          throw new Error("DBPR license file request failed (" + response.status + ").");
        }
        return new Uint8Array(await response.arrayBuffer());
      })().catch((error) => {
        cached = null;
        throw error;
      });
    }
    return new Response(await cached, { status: 200 });
  };
}
