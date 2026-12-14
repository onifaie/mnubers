import { ArgumentsHost, Catch, ConflictException, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';

/** Maps Postgres constraint errors to clear 409/400 answers and hides internals of anything unexpected. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly log = new Logger('Errors');
  catch(err: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (err instanceof HttpException) {
      res.status(err.getStatus()).json(normalise(err.getResponse()));
      return;
    }
    const pg = err as { code?: string; constraint?: string };
    if (pg?.code === '23505') {
      const e = new ConflictException({ message: 'القيمة مستخدمة مسبقاً', constraint: pg.constraint });
      res.status(409).json(e.getResponse());
      return;
    }
    if (pg?.code === '23503') {
      res.status(400).json({ message: 'مرجع غير صالح أو مرتبط ببيانات أخرى', constraint: pg.constraint });
      return;
    }
    this.log.error(err instanceof Error ? err.stack : String(err));
    res.status(500).json({ message: 'خطأ داخلي في الخادم' });
  }
}

function normalise(body: string | object) {
  return typeof body === 'string' ? { message: body } : body;
}
