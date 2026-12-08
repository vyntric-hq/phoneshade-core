/** Compares dotted iOS versions numerically: "26.10" is newer than "26.9". */
export function compareVersions(a: string, b: string): number {
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

function parse(v: string): number[] {
  if (!/^\d+(\.\d+){0,2}$/.test(v)) throw new RangeError(`not an iOS version: ${JSON.stringify(v)}`);
  return v.split(".").map(Number);
}
