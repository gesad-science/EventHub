import type { FastifyError, FastifyInstance } from 'fastify';
import { Type } from 'typebox';

// Erros no formato RFC 9457 (application/problem+json)
export class HttpProblem extends Error {
  constructor(
    readonly status: number,
    readonly title: string,
    readonly detail?: string,
  ) {
    super(detail ?? title);
  }
}

export const ProblemSchema = Type.Object({
  type: Type.String(),
  title: Type.String(),
  status: Type.Integer(),
  detail: Type.Optional(Type.String()),
  instance: Type.Optional(Type.String()),
});

export function registerProblemHandlers(app: FastifyInstance) {
  app.setErrorHandler((err: FastifyError | HttpProblem, req, reply) => {
    let status = 500;
    let title = 'Internal Server Error';
    let detail: string | undefined;

    if (err instanceof HttpProblem) {
      ({ status, title, detail } = err);
    } else if (err.validation) {
      status = 400;
      title = 'Bad Request';
      detail = err.message;
    } else if (err.statusCode && err.statusCode < 500) {
      status = err.statusCode;
      title = err.code ?? 'Error';
      detail = err.message;
    } else {
      req.log.error({ err }, 'erro não tratado');
    }

    reply
      .status(status)
      .type('application/problem+json')
      .send({ type: 'about:blank', title, status, detail, instance: req.url });
  });

  app.setNotFoundHandler((req, reply) => {
    reply
      .status(404)
      .type('application/problem+json')
      .send({ type: 'about:blank', title: 'Not Found', status: 404, instance: req.url });
  });
}
