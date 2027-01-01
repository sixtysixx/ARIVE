/**
 * Single source of the reported server version. `tests/version.test.ts` asserts
 * that it matches `package.json` and the example config, so a release bump that
 * misses one of them fails CI instead of shipping three different versions.
 */
export const VERSION = "3.6.1";
export function isNewerVersion(a: string, b: string): boolean {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}
