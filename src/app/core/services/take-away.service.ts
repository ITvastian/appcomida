import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { Observable, catchError, map, of } from 'rxjs';
import { ApiConfigService } from './api-config.service';
import { TenantContextService } from './tenant-context.service';

export interface OrderSettingsResponse {
  takeAway: { paymentRequired: boolean; paymentTimeoutMinutes: number };
  paymentMethods: { mercadopago: boolean; transfer: boolean };
}

export type EstadoTakeAway = 'awaiting_payment' | 'preparing' | 'delivered' | 'cancelled' | 'pending';

export interface TakeAwayStatusResponse {
  status: EstadoTakeAway;
  paymentStatus: 'pending' | 'paid' | 'cancelled';
  paymentDeadline: string | null;
  cancelReason: 'payment_timeout' | string | null;
}

export interface ItemTakeAway {
  name: string;
  quantity: number;
  // Unitario y sin extras.
  price: number;
  extras?: { name: string; price: number }[];
}

/** Pedido para llevar creado desde este celular (lo que devuelve POST /salon/order). */
export interface PedidoTakeAway {
  orderId: string;
  tenantId: string;
  total: number;
  paymentRequired: boolean;
  paymentDeadline: string | null;
  // Lo que se pidió. Falta si el pedido se retomó desde un 409 sin items.
  items?: ItemTakeAway[];
}

// No hay evento de WebSocket para Take Away: se consulta el estado cada tanto.
const INTERVALO_CONSULTA_MS = 7000;

/**
 * Pedido Take Away en curso del local activo. Se guarda en localStorage (`takeaway:<tenantId>`)
 * para poder retomarlo al volver de Mercado Pago o al reabrir la app.
 */
@Injectable({
  providedIn: 'root',
})
export class TakeAwayService {
  private readonly http = inject(HttpClient);
  private readonly apiConfig = inject(ApiConfigService);
  private readonly tenantContext = inject(TenantContextService);

  readonly pedido = signal<PedidoTakeAway | null>(null);
  readonly estado = signal<TakeAwayStatusResponse | null>(null);
  readonly esperandoPago = computed(() => {
    const estado = this.estado()?.status;
    // Sin estado todavía, si el local exige pago se asume que falta pagar.
    return estado ? estado === 'awaiting_payment' : !!this.pedido()?.paymentRequired;
  });
  readonly terminado = computed(() => {
    const estado = this.estado()?.status;
    return estado === 'delivered' || estado === 'cancelled';
  });

  // Pedido guardado que todavía no terminó (falta pagar, se prepara o se paga al retirar).
  // Si aún no se consultó el estado, se lo toma como activo.
  readonly activo = computed(() => !!this.pedido() && !this.terminado());

  private timer?: ReturnType<typeof setInterval>;
  private consultaEnCurso = false;

  constructor() {
    this.cargarGuardado();
  }

  /** Configuración del local. Si falla, se asume que no exige pago (el back igual valida). */
  getSettings(tenantId: string): Observable<OrderSettingsResponse | null> {
    return this.http
      .get<OrderSettingsResponse>(this.apiConfig.api('/public/order-settings'), { params: { tenantId } })
      .pipe(
        map((r) => r ?? null),
        catchError((error) => {
          console.warn('No se pudo consultar la configuración de pedidos:', error);
          return of(null);
        })
      );
  }

  guardar(pedido: PedidoTakeAway): void {
    this.pedido.set(pedido);
    this.estado.set(null);
    localStorage.setItem(this.clave(pedido.tenantId), JSON.stringify(pedido));
  }

  /** Olvida el pedido (al terminar o cuando el cliente cierra el aviso final). */
  olvidar(): void {
    this.detener();
    const pedido = this.pedido();
    if (pedido) {
      localStorage.removeItem(this.clave(pedido.tenantId));
    }
    this.pedido.set(null);
    this.estado.set(null);
  }

  /** Empieza a consultar el estado mientras el cliente está en la pantalla del pedido. */
  seguir(): void {
    this.cargarGuardado();
    this.refrescar();
    clearInterval(this.timer);
    this.timer = setInterval(() => this.refrescar(), INTERVALO_CONSULTA_MS);
  }

  detener(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  refrescar(): void {
    const pedido = this.pedido();
    if (!pedido || this.consultaEnCurso) {
      return;
    }
    this.consultaEnCurso = true;
    this.http
      .get<TakeAwayStatusResponse>(this.apiConfig.api(`/public/takeaway/${encodeURIComponent(pedido.orderId)}`), {
        params: { tenantId: pedido.tenantId },
      })
      .subscribe({
        next: (estado) => {
          this.consultaEnCurso = false;
          this.estado.set(estado ?? null);
          if (estado?.paymentDeadline && estado.paymentDeadline !== pedido.paymentDeadline) {
            this.guardar({ ...pedido, paymentDeadline: estado.paymentDeadline });
            this.estado.set(estado);
          }
          // Entregado o cancelado: ya no cambia, se deja de consultar.
          if (estado?.status === 'delivered' || estado?.status === 'cancelled') {
            this.detener();
          }
        },
        error: (error) => {
          this.consultaEnCurso = false;
          console.error('No se pudo consultar el pedido para llevar:', error);
        },
      });
  }

  private cargarGuardado(): void {
    const tenantId = this.tenantContext.getTenantId();
    if (!tenantId) {
      return;
    }
    if (this.pedido()?.tenantId === tenantId) {
      return;
    }
    try {
      const raw = localStorage.getItem(this.clave(tenantId));
      const pedido = raw ? (JSON.parse(raw) as PedidoTakeAway) : null;
      this.pedido.set(pedido?.orderId ? pedido : null);
      this.estado.set(null);
    } catch {
      this.pedido.set(null);
    }
  }

  private clave(tenantId: string): string {
    return `takeaway:${tenantId}`;
  }
}
