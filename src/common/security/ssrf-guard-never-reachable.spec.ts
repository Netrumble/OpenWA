import { isBlockedAddress } from './ssrf-guard';

/**
 * The never-reachable scope is what a host admitted by an SSRF_ALLOWED_HOSTS suffix entry is still checked against:
 * private cluster ranges pass, but loopback, link-local (cloud metadata), unspecified, multicast and reserved space
 * stay refused, including through the IPv6 forms that embed an IPv4.
 */
describe('isBlockedAddress never-reachable scope', () => {
  const blocked = [
    '127.0.0.1',
    '169.254.169.254',
    '0.0.0.0',
    '224.0.0.1',
    '240.0.0.1',
    '::',
    '::1',
    'fe80::1',
    'ff02::1',
    '::ffff:169.254.169.254',
    '::ffff:7f00:1',
    '2002:7f00:1::',
    '64:ff9b::a9fe:a9fe',
    'not-an-ip',
  ];
  const allowed = [
    '10.96.0.10',
    '172.16.5.4',
    '192.168.1.1',
    '100.64.0.1',
    'fd00::1',
    'fc00::5',
    '::ffff:10.0.0.1',
    '8.8.8.8',
    '2606:4700::1111',
  ];

  it.each(blocked)('%s is blocked', ip => expect(isBlockedAddress(ip, 'never-reachable')).toBe(true));
  it.each(allowed)('%s is allowed', ip => expect(isBlockedAddress(ip, 'never-reachable')).toBe(false));

  it('leaves the default scope unchanged', () => {
    for (const ip of ['10.96.0.10', 'fd00::1', '100.64.0.1']) expect(isBlockedAddress(ip)).toBe(true);
  });
});
