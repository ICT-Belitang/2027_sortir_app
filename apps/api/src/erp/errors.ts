/**
 * Why an ERP call failed. `retryable` is only ever true for reads: a write that timed
 * out may still have been applied, so the outbox (ICT-12) decides what to do.
 */
export type ErpErrorKind =
  | 'login' // iDempiere refused the ADLoginRequest (wrong user/password/role)
  | 'service' // iDempiere ran the service and reported an error
  | 'http' // non-2xx status
  | 'timeout'
  | 'network'
  | 'invalid_response'; // not the JSON shape we expect

export class ErpError extends Error {
  constructor(
    message: string,
    readonly kind: ErpErrorKind,
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ErpError';
  }
}
