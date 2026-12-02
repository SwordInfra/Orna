import { readFile, appendFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const key = 'orna/macos/latest.dmg';
const bucket = 'swordlab-downloads';
function parts(version) {
  if (typeof version !== 'string' || !/^[0-9]+(?:\.[0-9]+){0,3}$/.test(version)) throw new Error('Invalid release version');
  const numbers = version.split('.').map(Number);
  if (numbers.some(n => !Number.isSafeInteger(n) || n > 65535)) throw new Error('Invalid release version component');
  return [...numbers, 0, 0, 0].slice(0, 4);
}
export function publishedVersion(response) {
  if (response?.success !== true || !Array.isArray(response.result)) throw new Error('Could not list R2 release metadata');
  const object = response.result.find(item => item.key === key);
  if (!object) return null;
  const match = /^attachment; filename=Orna-Installer-(?:macOS-)?([0-9]+(?:\.[0-9]+){0,3})\.dmg$/.exec(object.http_metadata?.contentDisposition ?? '');
  if (!match || !Number.isSafeInteger(object.size) || object.size <= 0) throw new Error('Invalid existing R2 release metadata');
  parts(match[1]);
  return match[1];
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
async function main() {
  const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account, GITHUB_OUTPUT: output } = process.env;
  if (!token || !account) throw new Error('Missing Cloudflare release credentials');
  const version = (await readFile(new URL('../installer/macos/version.txt', import.meta.url), 'utf8')).trim();
  const url = new URL('https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(account)+'/r2/buckets/'+bucket+'/objects');
  url.searchParams.set('prefix', key);
  url.searchParams.set('include', 'httpMetadata');
  const response = await fetch(url, { headers: {Authorization: 'Bearer '+token}, signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error('R2 metadata request failed: HTTP '+response.status);
  const current = publishedVersion(await response.json());
  const decision = releaseDecision(version, current);
  console.log('R2 release:', current ?? 'none', 'candidate:', version, 'decision:', decision);
  if (decision === 'stale') throw new Error('Refusing to downgrade the published installer');
  if (process.argv.includes('--verify') && decision !== 'skip') throw new Error('Published version does not match the native version');
  if (output) await appendFile(output, 'publish='+String(decision === 'publish')+'\n');
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
