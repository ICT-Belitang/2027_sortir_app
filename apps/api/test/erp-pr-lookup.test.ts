import { describe, expect, it } from 'vitest';
import type { ErpLogin } from '../src/erp/envelope.js';
import { erpPrLookup } from '../src/erp/pr-lookup.js';

const login = { clientId: 1 } as ErpLogin;

/** Two ERP notas share one number (seen on staging 2026-12-04); only 9002 has a PR. */
function fake() {
  const asked: number[] = [];
  const services = {
    getTimbangInfo: async (_l: ErpLogin, notaNo: string) =>
      [9001, 9002].map((id) => ({ timbanganId: id, notaNo })) as never,
    getPrNumber: async (_l: ErpLogin, timbanganId: number) => {
      asked.push(timbanganId);
      return timbanganId === 9002 ? [{ prNo: 'PR.TEST.1', prId: 77 }] : [];
    },
  };
  return { asked, lookup: erpPrLookup(services) };
}

describe('PR lookup', () => {
  it('checks the PR of our own timbangan, not the first one with that number', async () => {
    const { asked, lookup } = fake();
    expect(await lookup.findByNota(login, 'N-DUP', 9002)).toEqual({ prNo: 'PR.TEST.1', prId: 77 });
    expect(await lookup.findByNota(login, 'N-DUP', 9001)).toBeNull();
    expect(asked).toEqual([9002, 9001]);
  });

  it('cannot tell when our timbangan is not in the answer: throws, so nothing is sent', async () => {
    const { lookup } = fake();
    await expect(lookup.findByNota(login, 'N-DUP', 9999)).rejects.toThrow(/tidak ditemukan/);
  });
});
