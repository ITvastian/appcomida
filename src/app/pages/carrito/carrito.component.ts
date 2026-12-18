import { PerfilService } from './../../core/services/perfil.service';
import { ProductosService } from './../../core/services/productos.service';
import { CommonModule } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  OnDestroy,
  ViewChild,
  inject,
  WritableSignal,
  signal,
} from '@angular/core';
import { Router, RouterModule } from '@angular/router';
import { ContadorCantidadComponent } from 'src/app/core/components/contador-cantidad/contador-cantidad.component';
import { Extra, Producto } from 'src/app/core/interface/productos';
import { CartService } from 'src/app/core/services/cart.service';
import { HeaderService } from 'src/app/core/services/header.service';
import { TenantContextService } from 'src/app/core/services/tenant-context.service';
import { firstValueFrom, reduce } from 'rxjs';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { ApiConfigService } from 'src/app/core/services/api-config.service';
import { RealtimeService } from 'src/app/core/services/realtime.service';
import { PedidoActivoService } from 'src/app/core/services/pedido-activo.service';
import { PedidoActivoComponent } from 'src/app/core/components/pedido-activo/pedido-activo.component';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TakeAwayService } from 'src/app/core/services/take-away.service';
import { SesionMesaService } from 'src/app/core/services/sesion-mesa.service';
import { telefonoValido } from 'src/app/pages/perfil/perfil.component';

@Component({
  selector: 'app-carrito',
  templateUrl: './carrito.component.html',
  styleUrls: ['./carrito.component.scss'],
  imports: [CommonModule, ContadorCantidadComponent, RouterModule, FormsModule, PedidoActivoComponent],
  standalone: true,
})
export class CarritoComponent implements OnDestroy {
  headerService = inject(HeaderService);
  CartService = inject(CartService);
  ProductosService = inject(ProductosService);
  perfilService = inject(PerfilService);
  tenantContextService = inject(TenantContextService);
  apiConfigService = inject(ApiConfigService);
  router = inject(Router);
  realtimeService = inject(RealtimeService);
  pedidoActivoService = inject(PedidoActivoService);
  takeAwayService = inject(TakeAwayService);
  sesionMesa = inject(SesionMesaService);
  // Configuración del local para Take Away (GET /public/order-settings).
  pagoObligatorioTakeAway = signal(false);
  minutosParaPagar = signal(30);
  private destroyRef = inject(DestroyRef);

  productosCarrito: WritableSignal<
    (Producto & { cantidad: number; extras: any[]; notas?: string })[]
  > = signal([]);
  cargandoCarrito = signal(true);
  enviandoPedido = signal(false);
  perfilIncompletoAlert = signal(false);
  private perfilAlertTimer?: ReturnType<typeof setTimeout>;
  private perfilAlertRestartTimer?: ReturnType<typeof setTimeout>;
  paso = 1;

  subtotal: number = 0;
  delivery: number = 0;
  total: number = 0;
  extraTotal = 0;
  extra: number = 0;
  entrega = `${this.perfilService.perfil()?.takeAway ? 'Si' : 'No'}`;

  @ViewChild('dialog') dialog!: ElementRef<HTMLDialogElement>;
  @ViewChild('tableDialog') tableDialog!: ElementRef<HTMLDialogElement>;
  @ViewChild('errorDialog') errorDialog!: ElementRef<HTMLDialogElement>;

  // Alto del panel fijo (.cta). Cambia con los datos/extras, por eso se observa.
  altoCta = signal(0);
  private ctaObserver?: ResizeObserver;

  @ViewChild('cta') set cta(ref: ElementRef<HTMLElement> | undefined) {
    this.ctaObserver?.disconnect();
    if (!ref) {
      this.altoCta.set(0);
      return;
    }
    this.ctaObserver = new ResizeObserver(([entry]) =>
      this.altoCta.set(Math.ceil(entry.borderBoxSize?.[0]?.blockSize ?? entry.target.getBoundingClientRect().height))
    );
    this.ctaObserver.observe(ref.nativeElement);
  }

  tituloErrorPedido = '';
  mensajeErrorPedido = '';
  private readonly apiUrl = this.apiConfigService.api('/salon/order');

  // Cache de productos para evitar llamadas duplicadas
  productosCache: { [id: string]: Producto } = {};

  ngOnInit(): void {
    this.headerService.titulo.set('Carrito');
    this.cargarConfiguracionTakeAway();
    // Estado al día del Take Away guardado, para saber si sigue activo.
    this.takeAwayService.refrescar();
    this.pedidoActivoService.refrescar();
    this.cargandoCarrito.set(true);
    this.buscarInfo().finally(() => {
      this.calcularinfo();
      this.cargandoCarrito.set(false);
    });

    this.realtimeService
      .menuChanges('productos')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.sincronizarConMenu());
  }

  // El servidor siempre cobra el precio actual: al cambiar el menú se recalcula el carrito
  // y se sacan los productos que ya no existen, avisándole al cliente.
  private async sincronizarConMenu(): Promise<void> {
    let catalogo: Producto[];
    try {
      catalogo = await firstValueFrom(this.ProductosService.getAllProducts());
    } catch (error) {
      // Sin catálogo no se puede saber qué se borró; no tocar el carrito.
      console.error('No se pudo sincronizar el carrito con el menú:', error);
      return;
    }

    const existe = (id: string) =>
      catalogo.some((p) => String(p._id).trim() === id || String(p.category).trim() === id);

    const eliminados: string[] = [];
    for (const item of [...this.CartService.carrito]) {
      const id = String(item.idProd).trim();
      if (!existe(id)) {
        const nombre = this.productosCarrito().find((p) => String(p._id) === id)?.name
          ?? this.productosCache[id]?.name;
        eliminados.push(nombre || 'Un producto');
        this.CartService.deleteProd(id);
      }
    }

    this.productosCache = {};
    for (const producto of catalogo) {
      this.productosCache[String(producto._id).trim()] = producto;
    }
    await this.buscarInfo();

    if (eliminados.length > 0) {
      this.abrirDialogoAviso(
        'Actualizamos el menú',
        eliminados.length === 1
          ? `${eliminados[0]} ya no está disponible y lo sacamos de tu pedido.`
          : `Estos productos ya no están disponibles y los sacamos de tu pedido: ${eliminados.join(', ')}.`
      );
    }
  }

  private cargarConfiguracionTakeAway(): void {
    const tenantId = this.tenantContextService.getTenantId();
    if (!tenantId) {
      return;
    }
    this.takeAwayService.getSettings(tenantId).subscribe((config) => {
      this.pagoObligatorioTakeAway.set(config?.takeAway?.paymentRequired === true);
      const minutos = Number(config?.takeAway?.paymentTimeoutMinutes);
      if (Number.isFinite(minutos) && minutos > 0) {
        this.minutosParaPagar.set(minutos);
      }
    });
  }

  esTakeAway(): boolean {
    return this.perfilService.perfil()?.takeAway ?? false;
  }

  ngOnDestroy(): void {
    this.ctaObserver?.disconnect();
    if (this.perfilAlertTimer) {
      clearTimeout(this.perfilAlertTimer);
    }
    if (this.perfilAlertRestartTimer) {
      clearTimeout(this.perfilAlertRestartTimer);
    }
  }

  getExtraName(extra: any): string {
    if (typeof extra?.name === 'string' && extra.name.trim()) {
      return extra.name;
    }
    return 'Extra';
  }

  getExtraPrice(extra: any): number {
    if (extra?.price !== undefined && extra?.price !== null && !isNaN(Number(extra.price))) {
      return Number(extra.price);
    }

    // Compatibilidad con datos viejos donde el precio llegaba en extra.name
    if (typeof extra?.name === 'string' && !isNaN(Number(extra.name))) {
      return Number(extra.name);
    }

    return 0;
  }

  // Los extras guardados en localStorage solo identifican cuáles eligió el cliente (por nombre).
  // El precio siempre sale del producto que devuelve la API; los que no existen en el producto se descartan.
  private resolverExtrasDesdeProducto(extrasCarrito: any[] | undefined, producto: Producto): Extra[] {
    if (!Array.isArray(extrasCarrito) || !Array.isArray(producto.extras)) {
      return [];
    }

    const extrasProducto = new Map<string, Extra>();
    for (const extra of producto.extras as any[]) {
      const name = typeof extra === 'string' ? extra : extra?.name;
      if (typeof name === 'string' && name.trim()) {
        extrasProducto.set(name.trim(), { name: name.trim(), price: this.getExtraPrice(extra) });
      }
    }

    const resueltos: Extra[] = [];
    for (const extra of extrasCarrito) {
      const encontrado = extrasProducto.get(this.getExtraName(extra).trim());
      if (encontrado && !resueltos.some((e) => e.name === encontrado.name)) {
        resueltos.push(encontrado);
      }
    }
    return resueltos;
  }

  getExtrasWithPrice(extras: any[]): any[] {
    if (!Array.isArray(extras)) {
      return [];
    }
    return extras.filter((extra) => this.getExtraPrice(extra) > 0);
  }

  formatPrice(value: number): string {
    const safeValue = Number(value);
    if (isNaN(safeValue)) {
      return '0';
    }
    return new Intl.NumberFormat('es-AR', {
      maximumFractionDigits: 0,
    }).format(safeValue);
  }

  async buscarInfo() {
    const productos: Array<Producto & { cantidad: number; extras: Extra[]; notas?: string }> = [];
    console.log('Productos cargados en el carrito:', productos);
    for (let i = 0; i < this.CartService.carrito.length; i++) {
      const itemCarrito = this.CartService.carrito[i];
      console.log('Procesando producto del carrito:', itemCarrito);
      let producto = this.productosCache[itemCarrito.idProd];
      if (!producto) {
        try {
          const productoObservable = this.ProductosService.getById(itemCarrito.idProd.toString());
          producto = await firstValueFrom(productoObservable);


          if (producto) {
            this.productosCache[itemCarrito.idProd] = producto;
          } else {
            console.warn(`Producto con id ${itemCarrito.idProd} no encontrado.`);
          }
        } catch (error) {
          console.error(`Error al obtener el producto con id ${itemCarrito.idProd}:`, error);
          continue;
        }
      }

      if (producto) {
        const resolvedId = String(producto._id || '').trim();
        if (!resolvedId) {
          continue;
        }

        const productoValido: Producto & {
          cantidad: number;
          extras: Extra[];
          notas?: string;
        } = {
          _id: resolvedId,
          category: producto.category,
          name: producto.name,
          price: producto.price,
          esVegano: producto.esVegano,
          esCeliaco: producto.esCeliaco,
          photoUrl: producto.photoUrl,
          ingredients: producto.ingredients,
          cantidad: itemCarrito.cantidad,
          extras: this.resolverExtrasDesdeProducto(itemCarrito.extras, producto),
          notas: itemCarrito.notas || '',
        };

        productos.push(productoValido);
      }
    }
    this.productosCarrito.set(productos);
    this.calcularinfo();
  }

  eliminarProd(category: string) {
    this.CartService.deleteProd(String(category));
    this.actualizarCarrito();
  }

  cambiarProductoCantidad(category: string, nuevaCantidad: number) {
    const itemActual = this.CartService.carrito.find(item => String(item.idProd) === String(category));
    if (!itemActual) {
      console.log("No se encontró el producto en el carrito.");
      return;
    }
    this.CartService.cambiarProd(String(category), nuevaCantidad);
    const productosActualizados = this.productosCarrito().map(producto => {
      if (String(producto._id) === String(category)) {
        return {
          ...producto,
          cantidad: nuevaCantidad,
        };
      }
      return producto;
    });

    this.productosCarrito.set(productosActualizados);
    this.calcularinfo();
  }
  calcularinfo() {
    this.subtotal = 0;
    this.extraTotal = 0;

    this.productosCarrito().forEach((item) => {
      const itemPrice = item.price ?? 0;
      const itemCantidad = item.cantidad ?? 1;
      const subtotalItem = itemPrice * itemCantidad;
      this.subtotal += subtotalItem;

      if (Array.isArray(item.extras)) {
        item.extras.forEach(extra => {
          const extraPrice = this.getExtraPrice(extra);
          if (extraPrice > 0) {
            this.extraTotal += extraPrice * itemCantidad;
          }
        });
      }
    });
    this.total = this.subtotal + this.extraTotal;
  }

  async actualizarCarrito() {
    this.cargandoCarrito.set(true);
    try {
      await this.buscarInfo();
      console.log('Productos en productosCarrito después de actualizar:', this.productosCarrito());
      this.calcularinfo();
    } finally {
      this.cargandoCarrito.set(false);
    }
  }

  async enviarMensaje() {
    const tenantId = this.tenantContextService.getTenantId();
    const takeAway = this.perfilService.perfil()?.takeAway ?? false;
    const tableNumber = this.tenantContextService.getTableNumber(undefined);
    if (!takeAway && !tableNumber) {
      this.abrirDialogoMesa('No encontramos el número de mesa de ingreso. Volve a entrar desde el QR de la mesa.');
      return false;
    }

    // Catálogo una sola vez (no un request por producto).
    let catalogo: Producto[];
    try {
      catalogo = await firstValueFrom(this.ProductosService.getAllProducts());
    } catch (error) {
      console.error('No se pudo verificar el catálogo antes de enviar:', error);
      this.abrirDialogoError('No pudimos verificar los productos. Revisá tu conexión e intentá de nuevo.');
      return false;
    }

    // Todo o nada: si falta un producto no se manda un pedido incompleto.
    const items: any[] = [];
    let faltanProductos = false;
    for (const itemCarrito of this.CartService.carrito) {
      const id = String(itemCarrito.idProd).trim();
      const producto = catalogo.find((p) => String(p._id).trim() === id || String(p.category).trim() === id);
      const productId = String(producto?._id ?? '').trim();
      if (!producto || !productId) {
        faltanProductos = true;
        continue;
      }

      items.push({
        productId,
        name: producto.name,
        quantity: itemCarrito.cantidad,
        price: producto.price,
        extras: this.resolverExtrasDesdeProducto(itemCarrito.extras, producto).map((extra) => ({
          name: extra.name,
          price: extra.price,
          quantity: 1,
        })),
      });
    }

    if (faltanProductos) {
      // Saca del carrito lo que ya no existe, recalcula y le avisa al cliente.
      await this.sincronizarConMenu();
      return false;
    }
    if (items.length === 0) {
      this.abrirDialogoError('Tu pedido está vacío.');
      return false;
    }

    const orden = {
      tenantId,
      tableNumber,
      customerName: this.perfilService.perfil()?.nombre || 'Cliente',
      takeAway,
      ...(takeAway ? { customerPhone: (this.perfilService.perfil()?.telefono ?? '').trim() } : {}),
      items: items
    };

    try {
      const response = await firstValueFrom(
        this.http.post(this.apiUrl, orden, {
          headers: new HttpHeaders({
            'x-tenant-id': tenantId,
          }),
        })
      );
      console.log('Orden enviada exitosamente al servidor:', response);
      if (takeAway) {
        this.guardarPedidoTakeAway(tenantId, response, items);
      } else {
        this.pedidoActivoService.refrescar();
      }
      return true;
    } catch (err) {
      console.error('Error al enviar la orden:', err);
      const mensajeBackend = (err as any)?.error?.message ?? (err as any)?.error?.error;
      // El back rechaza el pedido porque ya hay un Take Away activo (quizás hecho desde otro
      // celular): se guarda ese pedido para poder seguirlo y se muestra el aviso.
      const cuerpo = (err as any)?.error;
      if ((err as any)?.status === 409 && cuerpo?.code === 'TAKEAWAY_ACTIVE') {
        if (cuerpo.orderId) {
          this.guardarPedidoTakeAway(tenantId, cuerpo);
          this.takeAwayService.refrescar();
        }
        this.abrirDialogoAviso(
          'Ya tenés un pedido para llevar',
          typeof mensajeBackend === 'string' && mensajeBackend.trim()
            ? mensajeBackend
            : 'Podés hacer otro pedido cuando retires el que está en curso o si se cancela.'
        );
        return false;
      }
      // Teléfono rechazado: se muestra el mensaje junto al campo, en el perfil.
      if (takeAway && (err as any)?.status === 400 && typeof mensajeBackend === 'string' && /tel[eé]fono/i.test(mensajeBackend)) {
        this.dialog?.nativeElement?.close();
        this.router.navigate(['/perfil'], { queryParams: { errorTelefono: mensajeBackend } });
        return false;
      }
      this.abrirDialogoError(
        typeof mensajeBackend === 'string' && mensajeBackend.trim()
          ? mensajeBackend
          : 'Error al enviar la orden. Intenta de nuevo.'
      );
      return false;
    }
  }

  // Se guarda para seguirlo (y pagarlo si el local lo exige) desde /takeaway.
  private guardarPedidoTakeAway(tenantId: string, response: any, items?: any[]): void {
    const orderId = String(response?.orderId ?? '').trim();
    if (!orderId) {
      return;
    }
    const total = Number(response?.total);
    this.takeAwayService.guardar({
      orderId,
      tenantId,
      total: Number.isFinite(total) ? total : this.total,
      paymentRequired: response?.paymentRequired === true,
      paymentDeadline: typeof response?.paymentDeadline === 'string' ? response.paymentDeadline : null,
      items: (Array.isArray(items) ? items : Array.isArray(response?.items) ? response.items : []).map((item: any) => ({
        name: String(item?.name ?? ''),
        quantity: Number(item?.quantity) || 0,
        price: Number(item?.price) || 0,
        extras: (item?.extras ?? []).map((e: any) => ({ name: String(e?.name ?? ''), price: Number(e?.price) || 0 })),
      })),
    });
  }

  stars: any[] = new Array(5);
  rating: number = 0;
  hoverIndex: number = 0;
  private readonly ratingApiUrl = this.apiConfigService.api('/rating');
  clickSound: HTMLAudioElement;
  suggestionText = '';
  numeroMesaIngresado = '';
  mensajeMesaDialog = 'Ingresa el numero de mesa para continuar.';
  errorNumeroMesa = '';

  constructor(private http: HttpClient) {
    this.clickSound = new Audio('assets/sounds/click.wav');
  }




  // Enviando calificacion y notas al backend. 
  async enviarCalificacion() {
    const tenantId = this.tenantContextService.getTenantId();
    const feedback = {
      tenantId,
      rating: this.rating,
      suggestion: this.suggestionText
    };

    try {
      await firstValueFrom(
        this.http.post(this.ratingApiUrl, feedback, {
          headers: new HttpHeaders({
            'x-tenant-id': tenantId,
          }),
        })
      );
    } catch (error) {
      console.error('Error al enviar el rating:', error);
    }
  }
  rate(index: number): void {
    this.rating = index;
    this.playSound();
  }

  hover(index: number): void {
    this.hoverIndex = index;
  }

  playSound(): void {
    this.clickSound.play();
  }


  abrirConfirmacionPedido() {
    if (!this.perfilService.perfil()) {
      this.animarPerfilIncompleto();
      return;
    }

    // Un Take Away activo bloquea cualquier otro pedido (para llevar o de mesa).
    if (this.takeAwayService.activo()) {
      this.takeAwayService.refrescar();
      this.abrirDialogoAviso(
        'Ya tenés un pedido para llevar',
        'Podés hacer otro pedido cuando retires el que está en curso o si se cancela.'
      );
      return;
    }

    const takeAway = this.perfilService.perfil()?.takeAway ?? false;
    // Perfil guardado antes de pedir el teléfono: hay que completarlo.
    if (takeAway && !telefonoValido(this.perfilService.perfil()?.telefono)) {
      this.animarPerfilIncompleto();
      return;
    }
    const tableNumber = this.tenantContextService.getTableNumber(undefined);
    if (!takeAway && !tableNumber) {
      this.abrirDialogoMesa('No encontramos el número de mesa de ingreso. Volve a entrar desde el QR de la mesa.');
      return;
    }
    this.paso = 1;
    this.dialog.nativeElement.showModal();
  }

  private animarPerfilIncompleto(): void {
    if (this.perfilAlertTimer) {
      clearTimeout(this.perfilAlertTimer);
    }
    if (this.perfilAlertRestartTimer) {
      clearTimeout(this.perfilAlertRestartTimer);
    }

    this.perfilIncompletoAlert.set(false);
    this.perfilAlertRestartTimer = setTimeout(() => {
      this.perfilIncompletoAlert.set(true);
      this.perfilAlertTimer = setTimeout(() => {
        this.perfilIncompletoAlert.set(false);
      }, 1000);
    }, 0);
  }

  abrirDialogoMesa(mensajeInfo?: string) {
    this.mensajeMesaDialog = mensajeInfo || 'Ingresa el numero de mesa para continuar.';
    this.errorNumeroMesa = '';
    this.numeroMesaIngresado = '';
    if (this.dialog?.nativeElement?.open) {
      this.dialog.nativeElement.close();
    }
    this.tableDialog?.nativeElement?.showModal();
  }

  abrirDialogoError(mensaje: string) {
    this.abrirDialogoAviso('No pudimos enviar tu pedido', mensaje);
  }

  private abrirDialogoAviso(titulo: string, mensaje: string) {
    this.tituloErrorPedido = titulo;
    this.mensajeErrorPedido = mensaje;
    if (this.dialog?.nativeElement?.open) {
      this.dialog.nativeElement.close();
    }
    this.errorDialog?.nativeElement?.showModal();
  }

  cerrarDialogoError() {
    this.errorDialog.nativeElement.close();
  }

  cancelarIngresoMesa() {
    this.errorNumeroMesa = '';
    this.numeroMesaIngresado = '';
    this.tableDialog.nativeElement.close();
  }

  confirmarNumeroMesa() {
    const mesa = Number(this.numeroMesaIngresado);
    if (!Number.isInteger(mesa) || mesa <= 0) {
      this.errorNumeroMesa = 'El número de mesa debe ser mayor a 0';
      return;
    }

    const tenantId = this.tenantContextService.getTenantId();
    this.tenantContextService.setTableNumber(mesa);
    // Nueva mesa: primero su sesión; con ella se reabre el canal y se trae su pedido abierto.
    this.sesionMesa.iniciar(tenantId, mesa).subscribe({
      next: () => {
        this.pedidoActivoService.refrescar();
        this.errorNumeroMesa = '';
        this.tableDialog.nativeElement.close();
        this.abrirConfirmacionPedido();
      },
      error: (error) => {
        this.tenantContextService.clearTableNumber();
        this.errorNumeroMesa =
          error?.status === 404
            ? `La mesa ${mesa} no existe en este local.`
            : 'No pudimos conectarnos con la mesa. Intentá de nuevo.';
      },
    });
  }

  /** Paso 1: envía el pedido. Si sale bien, vacía el carrito y ofrece calificar (paso 2). */
  async confirmarPedido() {
    // Evita pedidos duplicados por varios toques mientras el POST está en curso.
    if (this.enviandoPedido()) {
      return;
    }
    this.enviandoPedido.set(true);

    try {
      const ordenEnviada = await this.enviarMensaje();
      if (!ordenEnviada) {
        return;
      }
      this.CartService.vaciar();
      // Pago obligatorio: directo a pagar, sin pasar por la calificación.
      if (this.esTakeAway() && this.takeAwayService.pedido()?.paymentRequired) {
        this.dialog.nativeElement.close();
        this.router.navigate(['/takeaway']);
        return;
      }
      this.suggestionText = '';
      this.rating = 0;
      this.paso = 2;
    } finally {
      this.enviandoPedido.set(false);
    }
  }

  /** Paso 2 (opcional): el pedido ya salió; solo se manda la calificación si la hay. */
  async terminarTrasPedido(enviarCalificacion: boolean) {
    if (enviarCalificacion && this.rating > 0) {
      await this.enviarCalificacion();
    }
    this.dialog.nativeElement.close();
  }

  // Mientras se envía, Esc (o el "atrás" del celular) no cierra el diálogo.
  bloquearCierreSiEnvia(event: Event) {
    if (this.enviandoPedido()) {
      event.preventDefault();
    }
  }

  // Al cerrar el diálogo después de pedir, el carrito quedó vacío: se muestra el pedido en curso.
  alCerrarDialogo() {
    if (this.paso === 2) {
      this.paso = 1;
      if (this.esTakeAway() && this.takeAwayService.pedido()) {
        this.router.navigate(['/takeaway']);
        return;
      }
      this.actualizarCarrito();
    }
  }

  editarPedido() {
    this.dialog.nativeElement.close();
  }
}
