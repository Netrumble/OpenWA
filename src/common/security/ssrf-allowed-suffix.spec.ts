import * as dnsPromises from 'dns/promises';
import {
  redactSsrfError,
  resolveSafeFetchTarget,
  SSRF_BLOCKED_CLIENT_MESSAGE,
  SsrfBlockedError,
  warnUnusableAllowedHosts,
} from './ssrf-guard';

jest.mock('dns/promises', () => {
  const actual = jest.requireActual<typeof import('dns/promises')>('dns/promises');
  return { __esModule: true, ...actual, lookup: jest.fn(actual.lookup) };
});

type Answer = { address: string; family: 4 | 6 };
const v4 = (address: string): Answer => ({ address, family: 4 });
const v6 = (address: string): Answer => ({ address, family: 6 });

/**
 * A suffix entry (`.svc.cluster.local`) admits every host under it, in any Kubernetes namespace, while the address
 * it resolves to is still pinned and still checked against the never-reachable ranges.
 */
describe('SSRF_ALLOWED_HOSTS suffix entries', () => {
  const original = process.env.SSRF_ALLOWED_HOSTS;
  let warn: jest.SpiedFunction<typeof console.warn>;

  const answer = (...addresses: Answer[]): void => {
    jest.mocked(dnsPromises.lookup).mockResolvedValue(addresses as never);
  };

  beforeEach(() => {
    process.env.SSRF_ALLOWED_HOSTS = '.svc.cluster.local';
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
    jest.mocked(dnsPromises.lookup).mockReset();
    if (original === undefined) delete process.env.SSRF_ALLOWED_HOSTS;
    else process.env.SSRF_ALLOWED_HOSTS = original;
  });

  it.each([v4('10.96.0.12'), v4('172.16.0.4'), v4('100.64.1.2'), v6('fd00::12')])(
    'admits a service in any namespace that resolves to %o, pinned to that address',
    async address => {
      answer(address);
      await expect(resolveSafeFetchTarget('http://n8n.automation.svc.cluster.local/hook')).resolves.toEqual([address]);
    },
  );

  it.each([
    'http://n8n.ns.svc.cluster.local./hook',
    'http://N8N.NS.SVC.Cluster.Local/hook',
    'http://n8n.ns.svc.cluster.local:8080/hook',
  ])('matches %s', async url => {
    answer(v4('10.96.0.12'));
    await expect(resolveSafeFetchTarget(url)).resolves.toEqual([v4('10.96.0.12')]);
  });

  it('accepts a suffix entry written with a trailing dot, the absolute form of the name', async () => {
    process.env.SSRF_ALLOWED_HOSTS = '.svc.cluster.local.';
    answer(v4('10.96.0.12'));
    await expect(resolveSafeFetchTarget('http://n8n.ns.svc.cluster.local./hook')).resolves.toEqual([v4('10.96.0.12')]);
    await expect(resolveSafeFetchTarget('http://n8n.ns.svc.cluster.local/hook')).resolves.toEqual([v4('10.96.0.12')]);
  });

  it.each([
    'http://svc.cluster.local/hook',
    'http://evilsvc.cluster.local/hook',
    'http://n8n.svc.cluster.local.attacker.com/hook',
  ])('refuses the bare suffix and the look-alike %s', async url => {
    answer(v4('10.0.0.5'));
    await expect(resolveSafeFetchTarget(url)).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it.each([
    [[v4('127.0.0.1')]],
    [[v4('169.254.169.254')]],
    [[v6('::1')]],
    [[v6('::ffff:169.254.169.254')]],
    [[v4('0.0.0.0')]],
    [[v4('10.96.0.10'), v4('169.254.169.254')]],
  ])('refuses a host whose answer %o holds a never-reachable address', async addresses => {
    answer(...addresses);
    await expect(resolveSafeFetchTarget('http://metadata.ns.svc.cluster.local/')).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );
  });

  it('refuses a host that resolves to nothing', async () => {
    answer();
    await expect(resolveSafeFetchTarget('http://gone.ns.svc.cluster.local/')).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('does not apply to an IP literal', async () => {
    await expect(resolveSafeFetchTarget('http://10.96.0.12/hook')).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('lets exact and suffix entries coexist, the exact one keeping its full bypass', async () => {
    process.env.SSRF_ALLOWED_HOSTS = 'minio,.svc.cluster.local';
    answer(v4('127.0.0.1'));
    await expect(resolveSafeFetchTarget('http://minio/bucket')).resolves.toEqual([v4('127.0.0.1')]);
    answer(v4('10.96.0.12'));
    await expect(resolveSafeFetchTarget('http://n8n.ns.svc.cluster.local/')).resolves.toEqual([v4('10.96.0.12')]);
  });

  it('names unusable suffix entries by position and reason without echoing them', () => {
    process.env.SSRF_ALLOWED_HOSTS = '.local, ., .10.0.0.1, .svc.cluster.local, .cluster.local';

    warnUnusableAllowedHosts();

    const lines = warn.mock.calls.map(([line]) => String(line)).filter(line => line.includes('SSRF_ALLOWED_HOSTS'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('entry 1 (a suffix with fewer than two labels)');
    expect(lines[0]).toContain('entry 2 (a suffix with fewer than two labels)');
    expect(lines[0]).toContain('entry 3 (an IP address as a suffix)');
    expect(lines[0]).not.toContain('entry 4');
    expect(lines[0]).not.toContain('entry 5');
    expect(lines[0]).not.toMatch(/cluster|10\.0\.0\.1/);
  });

  it('redacts a suffix refusal for the client', async () => {
    answer(v4('169.254.169.254'));
    const error = await resolveSafeFetchTarget('http://metadata.ns.svc.cluster.local/').catch((e: unknown) => e);
    expect(redactSsrfError(error)).toBe(SSRF_BLOCKED_CLIENT_MESSAGE);
  });
});
