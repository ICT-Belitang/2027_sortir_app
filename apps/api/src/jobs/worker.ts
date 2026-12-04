/**
 * Runs the ICT-12 jobs in this process: readiness, then posting, again and again.
 * Passes never overlap; stop() waits for the current pass. Several processes may run
 * it at once: outbox rows are claimed with FOR UPDATE SKIP LOCKED.
 */
import { hostname } from 'node:os';
import type { Db } from '../db/client.js';
import { erpPrLookup } from '../erp/pr-lookup.js';
import { erpProductTypes } from '../erp/product-types.js';
import type { Env } from '../env.js';
import type { ErpRuntime } from '../routes/erp-accounts.js';
import { ALERT, type JobDeps } from './deps.js';
import { runPosting } from './posting.js';
import { runReadiness } from './readiness.js';

export function jobDeps(db: Db, erp: ErpRuntime, env: Env, log: JobDeps['log']): JobDeps {
  return {
    db,
    erp,
    log,
    settings: {
      maxAttempts: env.OUTBOX_MAX_ATTEMPTS,
      staleAfterMs: env.OUTBOX_STALE_AFTER_MS,
      pr: {
        userId: env.ERP_PR_USER_ID,
        docTypeId: env.ERP_PR_DOCTYPE_ID,
        priceListId: env.ERP_PR_PRICELIST_ID,
      },
    },
    productTypes: erp.services && erpProductTypes(erp.services),
    prLookup: erp.services && erpPrLookup(erp.services),
    workerId: `${hostname()}:${process.pid}`,
  };
}

/** One readiness pass and one posting pass. */
export async function runJobsOnce(deps: JobDeps) {
  const readiness = await runReadiness(deps);
  const posting = await runPosting(deps);
  return { readiness, posting };
}

export function startJobs(deps: JobDeps, intervalMs: number) {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<unknown> = Promise.resolve();

  const tick = () => {
    current = runJobsOnce(deps)
      .then((r) => {
        if (r.readiness.ready || r.posting.posted || r.posting.needsCheck || r.posting.dead) {
          deps.log.info(r, 'jobs pass');
        }
      })
      .catch((err: unknown) => deps.log.error({ ...ALERT, err }, 'jobs pass failed'))
      .finally(() => {
        if (!stopped) timer = setTimeout(tick, intervalMs);
      });
  };
  tick();

  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await current;
    },
  };
}
