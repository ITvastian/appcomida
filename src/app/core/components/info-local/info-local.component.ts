import { CommonModule } from '@angular/common';
import { finalize } from 'rxjs';
import { Component, ElementRef, ViewChild, inject, signal } from '@angular/core';
import { InfoLocal, InfoLocalService } from '../../services/info-local.service';
import { TenantContextService } from '../../services/tenant-context.service';

/** Modal con los datos del local (teléfono, WhatsApp, dirección, horarios). Se abre con `abrir()`. */
@Component({
  selector: 'app-info-local',
  templateUrl: './info-local.component.html',
  styleUrls: ['./info-local.component.scss'],
  standalone: true,
  imports: [CommonModule],
})
export class InfoLocalComponent {
  readonly servicio = inject(InfoLocalService);
  private readonly tenantContext = inject(TenantContextService);

  @ViewChild('dialogo') dialogo!: ElementRef<HTMLDialogElement>;
  info = signal<InfoLocal | null>(null);
  cargando = signal(false);

  abrir(): void {
    this.cargando.set(true);
    this.servicio
      .getInfo(this.tenantContext.getTenantId())
      .pipe(finalize(() => this.cargando.set(false)))
      .subscribe((info) => this.info.set(info));
    this.dialogo.nativeElement.showModal();
  }

  cerrar(): void {
    this.dialogo.nativeElement.close();
  }

  // Tocar el fondo (fuera de la tarjeta) cierra el modal.
  alTocarFondo(event: MouseEvent): void {
    if (event.target === this.dialogo.nativeElement) {
      this.cerrar();
    }
  }
}
