import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, Injector, inject, signal } from '@angular/core';
import { Observable, Subject, finalize, tap } from 'rxjs';
import { ApiConfigService } from './api-config.service';
import { CartService } from './cart.service';
import { RealtimeService } from './realtime.service';
import { TenantContextService } from './tenant-context.service';

export interface SesionMesaResponse {
  success: boolean;
  tenantId: string;
  tableNumber: number;
  sessionId: string;
  isNew: boolean;
}

/**
 * Sesión de la mesa: la crea (o se une a la abierta) el POST al abrir desde el QR. El sessionId
 * viaja en el header x-table-session (lo agrega mesaSesionInterceptor) y en el WebSocket.
 * Cuando el back responde 403 TABLE_SESSION_INVALID (mesa cobrada o liberada) se termina:
 * se borra todo y se pide escanear el QR de nuevo. No se pide otra sesión sola, para no
 * meter a un cliente viejo en la sesión de la gente nueva.
 *
 * No inyecta HttpClient al construirse: el interceptor depende de este servicio.
 */
@Injectable({
  providedIn: 'root',
})
export class SesionMesaService {
  private readonly injector = inject(Injector);
  private readonly tenantContext = inject(TenantContextService);
  private readonly cart = inject(CartService);
  private readonly realtime = inject(RealtimeService);

  // true mientras se pide la sesión: en ese rato, un 403 de una llamada sin sesión no la termina.
  readonly iniciando = signal(false);
  // Se muestra el aviso "escaneá el QR de nuevo".
  readonly terminada = signal(false);
  // Avisa a los servicios con datos de la mesa (cuenta, llamados) que los borren.
  readonly terminada$ = new Subject<void>();

  constructor() {
    // El WebSocket se conecta con session= solo si hay sesión: si la rechaza, terminó.
    this.realtime.on('connection_established').subscribe((evento) => {
      if (evento.tableSessionInvalid && this.sessionId()) {
        this.terminar();
      }
    });
  }

  /** sessionId de la mesa activa, o '' si no hay. */
  sessionId(): string {
    return this.tenantContext.getTableSession();
  }

  /** Crea la sesión de la mesa o se une a la abierta. 404 = la mesa no existe. */
  iniciar(tenantId: string, mesa: number): Observable<SesionMesaResponse> {
    const http = this.injector.get(HttpClient);
    this.iniciando.set(true);
    return http
      .post<SesionMesaResponse>(
        this.apiConfig().api(`/public/salon/table/${mesa}/session`),
        {},
        { headers: new HttpHeaders({ 'x-tenant-id': tenantId }) }
      )
      .pipe(
        tap((respuesta) => {
          if (!respuesta?.sessionId) {
            throw new Error('La respuesta no trae sessionId.');
          }
          this.tenantContext.setTableSession(tenantId, mesa, respuesta.sessionId);
          this.terminada.set(false);
          // Reabre el canal con table= y session=.
          this.realtime.conectar();
        }),
        finalize(() => this.iniciando.set(false))
      );
  }

  /** La mesa se cobró o se liberó: borra la cuenta, el carrito y la mesa, y pide escanear el QR. */
  terminar(): void {
    this.tenantContext.clearTableSession();
    this.cart.vaciar();
    this.tenantContext.clearTableNumber();
    this.terminada$.next();
    this.terminada.set(true);
    // Sin mesa, el canal queda solo con los avisos del local.
    this.realtime.conectar();
  }

  descartarAviso(): void {
    this.terminada.set(false);
  }

  private apiConfig(): ApiConfigService {
    return this.injector.get(ApiConfigService);
  }
}
