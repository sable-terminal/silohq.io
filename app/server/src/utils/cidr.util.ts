// Addresses and ranges (CIDR) for Developer Mode's allow-lists (ENG-725): an organisation's, and a credential's own.
//
// A list holds IPv4 and IPv6 ranges. An address alone is its own range (/32 or /128). A range given with host bits set
// (192.168.1.5/24) is taken as its network (192.168.1.0/24), as Postgres's cidr type requires, and saved that way, so the
// page shows what is held. A client's IPv4 address seen as IPv6 (::ffff:203.0.113.7) is matched as IPv4.

import { BlockList, isIPv4, isIPv6 } from 'node:net';

/** The network of an address or range, as Postgres's cidr writes it; undefined when it is neither. */
export function normaliseCidr(text: string): string | undefined {
  const [address, prefixText, extra] = text.trim().split('/');
  if (address === undefined || extra !== undefined) return undefined;
  if (prefixText !== undefined && !/^\d{1,3}$/.test(prefixText)) return undefined;
  if (isIPv4(address)) {
    const prefix = prefixText === undefined ? 32 : Number(prefixText);
    if (prefix > 32) return undefined;
    const value = address.split('.').reduce((n, octet) => (n << 8n) | BigInt(Number(octet)), 0n);
    const network = prefix === 0 ? 0n : value & (((1n << 32n) - 1n) ^ ((1n << BigInt(32 - prefix)) - 1n));
    const octets = [24n, 16n, 8n, 0n].map((shift) => String((network >> shift) & 255n));
    return `${octets.join('.')}/${prefix}`;
  }
  if (isIPv6(address) && !address.includes('%')) {
    const prefix = prefixText === undefined ? 128 : Number(prefixText);
    if (prefix > 128) return undefined;
    const value = ipv6Value(address);
    if (value === undefined) return undefined;
    const all = (1n << 128n) - 1n;
    const network = prefix === 0 ? 0n : value & (all ^ ((1n << BigInt(128 - prefix)) - 1n));
    const groups: string[] = [];
    for (let shift = 112n; shift >= 0n; shift -= 16n) groups.push(((network >> shift) & 0xffffn).toString(16));
    return `${compress(groups)}/${prefix}`;
  }
  return undefined;
}

/** Each entry as its network, in order, without repeats; the first that is not an address or a range is named. */
export function normaliseCidrs(list: readonly string[]): { ranges: string[] } | { invalid: string } {
  const ranges: string[] = [];
  for (const entry of list) {
    const range = normaliseCidr(entry);
    if (range === undefined) return { invalid: entry };
    if (!ranges.includes(range)) ranges.push(range);
  }
  return { ranges };
}

/** A client's address as it is matched: an IPv4 address seen as IPv6 is IPv4; a zone is dropped. */
export function clientAddress(address: string): string {
  const bare = address.split('%')[0]!;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(bare);
  return mapped !== null ? mapped[1]! : bare;
}

/** Whether an address is in a list's ranges. An address that is not one is in none. */
export function addressIn(address: string | undefined, ranges: readonly string[]): boolean {
  if (address === undefined) return false;
  const client = clientAddress(address);
  const family = isIPv4(client) ? 'ipv4' : isIPv6(client) ? 'ipv6' : undefined;
  if (family === undefined) return false;
  const list = new BlockList();
  for (const range of ranges) {
    const [network, prefix] = range.split('/');
    if (network === undefined || prefix === undefined) continue;
    const type = isIPv4(network) ? 'ipv4' : isIPv6(network) ? 'ipv6' : undefined;
    if (type !== undefined) list.addSubnet(network, Number(prefix), type);
  }
  return list.check(client, family);
}

/** Whether an address may call: in every list that is not empty. */
export function addressAllowed(address: string | undefined, lists: readonly (readonly string[])[]): boolean {
  return lists.every((ranges) => ranges.length === 0 || addressIn(address, ranges));
}

function ipv6Value(address: string): bigint | undefined {
  let text = address;
  // An IPv4 tail (::ffff:203.0.113.7) as its two groups.
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (tail !== null) {
    const octets = tail[1]!.split('.').map(Number);
    text = `${text.slice(0, tail.index)}${((octets[0]! << 8) | octets[1]!).toString(16)}:${((octets[2]! << 8) | octets[3]!).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const head = halves[0] === '' ? [] : halves[0]!.split(':');
  const rest = halves.length === 2 ? (halves[1] === '' ? [] : halves[1]!.split(':')) : [];
  const missing = 8 - head.length - rest.length;
  if ((halves.length === 2 && missing < 1) || (halves.length === 1 && missing !== 0)) return undefined;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...rest];
  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return undefined;
    value = (value << 16n) | BigInt(Number.parseInt(group, 16));
  }
  return value;
}

/** RFC 5952: the longest run of two or more zero groups as ::. */
function compress(groups: readonly string[]): string {
  let best = { start: -1, length: 0 };
  for (let i = 0; i < groups.length;) {
    if (groups[i] !== '0') { i += 1; continue; }
    let j = i;
    while (j < groups.length && groups[j] === '0') j += 1;
    if (j - i > best.length) best = { start: i, length: j - i };
    i = j;
  }
  if (best.length < 2) return groups.join(':');
  return `${groups.slice(0, best.start).join(':')}::${groups.slice(best.start + best.length).join(':')}`;
}
