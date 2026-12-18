import { HttpErrorResponse, HttpInterceptorFn, HttpRequest } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, throwError } from 'rxjs';
import { SesionMesaService } from '../services/sesion-mesa.service';

/** Llamadas que pertenecen a la mesa y llevan el header x-table-session. */
function esLlamadaDeMesa(req: HttpRequest<unknown>): boolean {
  const url = req.url.split('?')[0];
  const body = (req.body ?? {}) as Record<string, unknown>;

  if (/\/public\/salon\/table\/[^/]+$/.test(url)) return req.method === 'GET';
  // Los pedidos Take Away no la necesitan.
  if (/\/salon\/order$/.test(url)) return req.method === 'POST' && body['takeAway'] !== true;
  if (/\/(bill-requests|waiter-requests)\/new$/.test(url)) return true;
  if (/\/public\/table-requests$/.test(url)) return true;
  // Pagos: solo los de la cuenta de la mesa (los de Take Away van con orderId).
  if (/\/payments\/(mercadopago\/create|transfer\/init)$/.test(url)) return body['tableNumber'] !== undefined;
  return false;
}

/**
 * Agrega x-table-session a las llamadas de mesa. Si el back responde 403 TABLE_SESSION_INVALID
 * (la mesa se cobró o se liberó), termina la sesión y se le pide al cliente escanear el QR.
 */
export const sesionMesaInterceptor: HttpInterceptorFn = (req, next) => {
  if (!esLlamadaDeMesa(req)) {
    return next(req);
  }

  const sesionMesa = inject(SesionMesaService);
  const sessionId = sesionMesa.sessionId();
  const conSesion = sessionId ? req.clone({ setHeaders: { 'x-table-session': sessionId } }) : req;

  return next(conSesion).pipe(
    catchError((error: unknown) => {
      if (
        error instanceof HttpErrorResponse &&
        error.status === 403 &&
        error.error?.code === 'TABLE_SESSION_INVALID' &&
        // Sin sesión porque se está pidiendo en este momento: no es una sesión vencida.
        (sessionId || !sesionMesa.iniciando())
      ) {
        sesionMesa.terminar();
      }
      return throwError(() => error);
    })
  );
};
