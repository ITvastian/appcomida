import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { finalize } from 'rxjs';
import { HeaderService } from 'src/app/core/services/header.service';
import { PaymentsService, TransferenciaResponse } from 'src/app/core/services/payments.service';
import { ItemTakeAway, TakeAwayService } from 'src/app/core/services/take-away.service';

/** Seguimiento de un pedido para llevar: pago (si el local lo exige), preparación y entrega. */
@Component({
  selector: 'app-take-away',
  templateUrl: './take-away.component.html',
  styleUrls: ['./take-away.component.scss'],
  standalone: true,
  imports: [CommonModule, RouterModule],
})
export class TakeAwayComponent implements OnInit, OnDestroy {
  private static readonly MAX_REINTENTOS_PAGO = 4;

  readonly servicio = inject(TakeAwayService);
  private readonly payments = inject(PaymentsService);
  private readonly headerService = inject(HeaderService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly pedido = this.servicio.pedido;
  readonly estado = this.servicio.estado;

  mercadoPagoDisponible = signal(true);
  transferenciaDisponible = signal(false);
  readonly hayPagoOnline = computed(() => this.mercadoPagoDisponible() || this.transferenciaDisponible());

  procesandoPago = signal(false);
  iniciandoTransferencia = signal(false);
  datosTransferencia = signal<TransferenciaResponse | null>(null);
  // El cliente volvió de Mercado Pago o pidió los datos de transferencia: se espera la confirmación.
  medioEnEspera = signal<'mercadopago' | 'transferencia' | null>(null);
  copiado = signal<'alias' | 'cbu' | null>(null);
  mensaje = signal('');

  private ahora = signal(Date.now());
  private reloj?: ReturnType<typeof setInterval>;
  private copiadoTimer?: ReturnType<typeof setTimeout>;

  readonly vencimiento = computed(() => {
    const fecha = this.estado()?.paymentDeadline ?? this.pedido()?.paymentDeadline;
    const ms = fecha ? new Date(fecha).getTime() : NaN;
    return Number.isFinite(ms) ? ms : null;
  });

  /** "mm:ss" que faltan para que se cancele; null si no hay plazo. */
  readonly restante = computed(() => {
    const vence = this.vencimiento();
    if (vence === null) return null;
    const seg = Math.max(0, Math.floor((vence - this.ahora()) / 1000));
    return `${String(Math.floor(seg / 60)).padStart(2, '0')}:${String(seg % 60).padStart(2, '0')}`;
  });

  readonly vencido = computed(() => {
    const vence = this.vencimiento();
    return vence !== null && vence <= this.ahora();
  });

  ngOnInit(): void {
    this.headerService.titulo.set('Tu pedido');
    this.servicio.seguir();
    this.reloj = setInterval(() => this.ahora.set(Date.now()), 1000);
    this.procesarRegresoDeMercadoPago();
    this.cargarMetodos();
  }

  ngOnDestroy(): void {
    this.servicio.detener();
    clearInterval(this.reloj);
    clearTimeout(this.copiadoTimer);
  }

  private cargarMetodos(): void {
    const tenantId = this.pedido()?.tenantId;
    if (!tenantId) return;
    this.payments.getMetodos(tenantId).subscribe({
      next: (m) => {
        this.mercadoPagoDisponible.set(m?.mercadopago === true);
        this.transferenciaDisponible.set(m?.transfer === true);
      },
      error: (error) => console.warn('No se pudieron consultar los medios de pago:', error),
    });
  }

  pagarConMercadoPago(intento = 0): void {
    const pedido = this.pedido();
    if (!pedido) return;
    this.procesandoPago.set(true);
    this.payments.createMercadoPagoCheckout({ tenantId: pedido.tenantId, orderId: pedido.orderId }).subscribe({
      next: (r) => {
        try {
          const url = new URL(r?.checkoutUrl ?? '');
          if (url.protocol !== 'https:') throw new Error('La URL de pago debe usar HTTPS.');
          window.location.assign(url.toString());
        } catch (error) {
          console.error('URL de pago inválida:', error);
          this.procesandoPago.set(false);
          this.mensaje.set('El enlace de pago recibido no es válido.');
        }
      },
      error: (error) => {
        if (error?.status === 409 && intento < TakeAwayComponent.MAX_REINTENTOS_PAGO) {
          setTimeout(() => this.pagarConMercadoPago(intento + 1), 2500);
          return;
        }
        this.procesandoPago.set(false);
        this.manejarError(error, 'No se pudo continuar con el pago. Intentá de nuevo.');
        if (error?.status === 400) this.mercadoPagoDisponible.set(false);
      },
    });
  }

  pagarPorTransferencia(): void {
    const pedido = this.pedido();
    if (!pedido) return;
    this.iniciandoTransferencia.set(true);
    this.payments
      .initializeTransfer({ tenantId: pedido.tenantId, orderId: pedido.orderId })
      .pipe(finalize(() => this.iniciandoTransferencia.set(false)))
      .subscribe({
        next: (r) => {
          if (!r?.success || !r.transfer) {
            this.mensaje.set('No pudimos obtener los datos para transferir. Intentá de nuevo.');
            return;
          }
          this.datosTransferencia.set(r);
          this.medioEnEspera.set('transferencia');
        },
        error: (error) => {
          if (error?.status === 400) this.transferenciaDisponible.set(false);
          this.manejarError(error, 'No pudimos obtener los datos para transferir. Intentá de nuevo.');
        },
      });
  }

  private manejarError(error: any, porDefecto: string): void {
    // 404: no hay nada pendiente (ya se pagó o se canceló): el estado lo aclara.
    this.servicio.refrescar();
    if (error?.status === 404) return;
    console.error('Error en el pago del pedido para llevar:', error);
    this.mensaje.set(error?.error?.message ?? error?.error?.error ?? porDefecto);
  }

  // Solo para mostrar la línea; el total viene del servidor.
  totalItem(item: ItemTakeAway): number {
    const extras = (item.extras ?? []).reduce((suma, e) => suma + (Number(e.price) || 0), 0);
    return ((Number(item.price) || 0) + extras) * (Number(item.quantity) || 0);
  }

  volverAMediosDePago(): void {
    this.datosTransferencia.set(null);
  }

  async copiar(valor: string | undefined, campo: 'alias' | 'cbu'): Promise<void> {
    if (!valor) return;
    try {
      await navigator.clipboard.writeText(valor);
    } catch {
      const input = document.createElement('textarea');
      input.value = valor;
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      input.remove();
    }
    this.copiado.set(campo);
    clearTimeout(this.copiadoTimer);
    this.copiadoTimer = setTimeout(() => this.copiado.set(null), 1800);
  }

  formatearCuit(cuit: string | undefined): string {
    const d = (cuit ?? '').replace(/\D/g, '');
    return d.length === 11 ? `${d.slice(0, 2)}-${d.slice(2, 10)}-${d.slice(10)}` : cuit ?? '';
  }

  /** Cierra el seguimiento (pedido entregado o cancelado) y vuelve al menú. */
  terminar(): void {
    this.servicio.olvidar();
    this.router.navigate(['/home']);
  }

  // Volver del checkout no confirma nada: el pago vale cuando el estado pasa a "preparing".
  private procesarRegresoDeMercadoPago(): void {
    const params = this.route.snapshot.queryParamMap;
    if (!params.has('payment_id') && !params.has('collection_status') && !params.has('preference_id')) return;

    const estado = (params.get('collection_status') || params.get('status') || '').toLowerCase();
    if (estado === 'approved' || estado === 'pending' || estado === 'in_process') {
      this.medioEnEspera.set('mercadopago');
    } else {
      this.mensaje.set('El pago no se completó. Podés intentarlo de nuevo antes de que venza el plazo.');
    }
    // Se limpian los parámetros para que un refresh no repita el aviso.
    this.router.navigate([], { queryParams: {}, replaceUrl: true });
  }
}
