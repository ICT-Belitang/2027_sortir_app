/**
 * One JSON error shape for every endpoint (ICT-11):
 *   { "error": "<message for people>", "code": "<stable code>", "fields"?: ["name", ...] }
 * Never a stack trace, never a request value (it can be a password).
 */
import type { FastifyReply } from 'fastify';
import { z } from 'zod';

export interface ErrorBody {
  error: string;
  code: string;
  fields?: string[];
}

export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly fields?: string[],
  ) {
    super(message);
  }

  get body(): ErrorBody {
    return { error: this.message, code: this.code, ...(this.fields && { fields: this.fields }) };
  }
}

export function sendError(reply: FastifyReply, err: HttpError) {
  return reply.code(err.statusCode).send(err.body);
}

/** Validates with Zod; on failure throws a 400 naming the bad fields only. */
export function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  const fields = [...new Set(result.error.issues.map((i) => i.path.join('.') || '(body)'))];
  throw new HttpError(400, 'invalid_request', 'Data tidak valid', fields);
}

/** Default codes for statuses Fastify raises itself (bad JSON, 404, 413, ...). */
export function codeForStatus(status: number): string {
  if (status === 400) return 'invalid_request';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 413) return 'payload_too_large';
  if (status === 415) return 'unsupported_media_type';
  if (status === 429) return 'rate_limited';
  if (status === 503) return 'unavailable';
  return status >= 500 ? 'internal_error' : 'error';
}
