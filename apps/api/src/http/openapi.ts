/**
 * OpenAPI 3.1 document built from the same Zod schemas the routes validate with (ICT-11).
 * Each route adds itself with `docs.add(...)`; GET /api/v1/openapi.json serves the result.
 */
import { z } from 'zod';
import type { Role } from '../auth/roles.js';

export interface RouteDoc {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  /** Fastify style (/turus/:code); converted to OpenAPI style ({code}). */
  path: string;
  summary: string;
  tag: string;
  minRole: Role | 'public';
  params?: z.ZodObject;
  query?: z.ZodObject;
  body?: z.ZodType;
  /** Extra responses besides 200, e.g. { 409: 'Nota sudah disortir' }. */
  responses?: Record<number, string>;
}

const jsonSchema = (s: z.ZodType) =>
  z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;

const errorSchema = {
  type: 'object',
  required: ['error', 'code'],
  properties: {
    error: { type: 'string', description: 'Message for people (Indonesian)' },
    code: { type: 'string', description: 'Stable machine-readable code' },
    fields: { type: 'array', items: { type: 'string' }, description: 'Invalid fields (400)' },
  },
};

export function createApiDocs() {
  const routes: RouteDoc[] = [];

  function document(): Record<string, unknown> {
    const paths: Record<string, Record<string, unknown>> = {};
    for (const r of routes) {
      const path = r.path.replace(/:(\w+)/g, '{$1}');
      const parameters = [
        ...Object.entries(r.params?.shape ?? {}).map(([name, s]) => ({
          name,
          in: 'path',
          required: true,
          schema: jsonSchema(s as z.ZodType),
        })),
        ...Object.entries(r.query?.shape ?? {}).map(([name, s]) => ({
          name,
          in: 'query',
          required: !(s as z.ZodType).safeParse(undefined).success,
          schema: jsonSchema(s as z.ZodType),
        })),
      ];
      const errors: Record<number, string> = {};
      if (r.body || r.params || r.query) errors[400] = 'Data tidak valid';
      if (r.minRole !== 'public')
        Object.assign(errors, { 401: 'Belum masuk', 403: 'Tidak ada akses' });
      Object.assign(errors, r.responses);
      (paths[path] ??= {})[r.method] = {
        summary: r.summary,
        tags: [r.tag],
        ...(r.minRole !== 'public' && {
          security: [{ clerkSession: [] }],
          description: `Peran minimal: ${r.minRole}`,
        }),
        ...(parameters.length > 0 && { parameters }),
        ...(r.body && {
          requestBody: {
            required: true,
            content: { 'application/json': { schema: jsonSchema(r.body) } },
          },
        }),
        responses: {
          200: { description: 'OK' },
          ...Object.fromEntries(
            Object.entries(errors).map(([status, description]) => [
              status,
              { description, content: { 'application/json': { schema: errorSchema } } },
            ]),
          ),
        },
      };
    }
    return {
      openapi: '3.1.0',
      info: {
        title: 'Turus Sortir API',
        version: '2.0.0',
        description:
          'API Turus Sortir v2. Semua endpoint /api butuh token sesi Clerk (Bearer). ' +
          'Error selalu berbentuk { error, code, fields? }.',
      },
      components: {
        securitySchemes: { clerkSession: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      },
      paths,
    };
  }

  return { add: (doc: RouteDoc) => void routes.push(doc), document };
}

export type ApiDocs = ReturnType<typeof createApiDocs>;
