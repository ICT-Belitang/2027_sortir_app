/**
 * Does the ERP already have a PR for this nota? (ICT-12, no duplicate PRs.)
 *   getTimbangInfo (filter Value = nota number) → BPR_Timbangan_ID,
 *   getPRNumber (filter BPR_Timbangan_ID)       → the PR, or no rows.
 *
 * Throws when it cannot tell (nota not found, ERP error): the caller must then not send.
 */
import type { PrLookup } from '../jobs/deps.js';
import { ErpError } from './errors.js';
import type { ErpServices } from './services.js';

export function erpPrLookup(
  services: Pick<ErpServices, 'getTimbangInfo' | 'getPrNumber'>,
): PrLookup {
  return {
    async findByNota(login, notaNo) {
      const info = (await services.getTimbangInfo(login, notaNo)).find((n) => n.notaNo === notaNo);
      if (!info) {
        throw new ErpError(
          `Nota ${notaNo} tidak ditemukan di ERP; tidak bisa memeriksa PR`,
          'invalid_response',
          false,
        );
      }
      const [pr] = await services.getPrNumber(login, info.timbanganId);
      return pr ? { prNo: pr.prNo, prId: pr.prId } : null;
    },
  };
}
