function parts(version) {
  if (typeof version !== 'string' || !/^[0-9]+(?:\.[0-9]+){0,3}$/.test(version)) throw new Error('Invalid release version');
  const numbers = version.split('.').map(Number);
  if (numbers.some(n => !Number.isSafeInteger(n) || n > 65535)) throw new Error('Invalid release version component');
  return [...numbers, 0, 0, 0].slice(0, 4);
}
export function releaseDecision(candidate, current) {
  const a = parts(candidate);
  if (current === null) return 'publish';
  const b = parts(current);
  for (let i = 0; i < 4; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 'publish' : 'stale';
  }
  return 'skip';
}
