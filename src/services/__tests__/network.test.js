import { describe, it, expect } from 'vitest';
import { pcCountText, hasRoomForPc, countdownText, addressText, addressesToShow, parsePort } from '../network';

describe('The shop network page\'s wording', () => {
  it('counts the PCs, this PC included', () => {
    expect(pcCountText({ used: 1, limit: 3 })).toBe('1 of 3 PCs');
    expect(pcCountText({ used: 1, limit: 1 })).toBe('1 of 1 PC');
    expect(pcCountText({ used: 4, limit: null })).toBe('4 PCs');
    expect(pcCountText({ used: 1, limit: -1 })).toBe('1 PC');
  });

  it('has room for another PC below the plan\'s limit only', () => {
    expect(hasRoomForPc({ used: 2, limit: 3 })).toBe(true);
    expect(hasRoomForPc({ used: 3, limit: 3 })).toBe(false);
    // Over the limit after a downgrade: the PCs paired keep working, none more
    expect(hasRoomForPc({ used: 4, limit: 3 })).toBe(false);
    expect(hasRoomForPc({ used: 9, limit: null })).toBe(true);
  });

  it('counts down in minutes and seconds', () => {
    expect(countdownText(10 * 60 * 1000)).toBe('10:00');
    expect(countdownText(65 * 1000)).toBe('1:05');
    expect(countdownText(500)).toBe('0:01');
    expect(countdownText(-2000)).toBe('0:00');
  });

  it('reads the port box', () => {
    expect(addressText('192.168.1.20', 47821)).toBe('192.168.1.20:47821');
    expect(parsePort('47821')).toBe(47821);
    expect(parsePort(' 48000 ')).toBe(48000);
    expect(parsePort('80')).toBeNull();
    expect(parsePort('70000')).toBeNull();
    expect(parsePort('47821.5')).toBeNull();
    expect(parsePort('')).toBeNull();
  });
});

describe('The addresses the other PCs type', () => {
  it('leaves out this PC\'s virtual networks and self-assigned addresses', () => {
    const wifi = { address: '192.168.100.18', network: 'WiFi' };
    const cable = { address: '192.168.1.20', network: 'Ethernet' };
    const hyperV = { address: '172.24.240.1', network: 'vEthernet (Default Switch)' };
    const wsl = { address: '172.18.112.1', network: 'vEthernet (WSL (Hyper-V firewall))' };
    const noNetwork = { address: '169.254.10.3', network: 'Ethernet 2' };
    expect(addressesToShow([wifi, hyperV, wsl, cable, noNetwork])).toEqual([wifi, cable]);
    // Nothing else: the virtual ones are better than nothing
    expect(addressesToShow([hyperV, noNetwork])).toEqual([hyperV]);
    expect(addressesToShow([noNetwork])).toEqual([]);
    expect(addressesToShow()).toEqual([]);
  });
});
