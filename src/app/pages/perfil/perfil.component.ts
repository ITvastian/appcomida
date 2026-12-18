import { CommonModule } from '@angular/common';
import { Component, inject } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Perfil } from 'src/app/core/interface/perfil';
import { HeaderService } from 'src/app/core/services/header.service';
import { PerfilService } from 'src/app/core/services/perfil.service';

// Igual que el backend: 6 a 15 dígitos; se aceptan +, espacios, guiones y paréntesis.
const REGEX_TELEFONO = /^(?=(?:\D*\d){6,15}\D*$)[+\d\s()\-]+$/;
export const PATRON_TELEFONO = REGEX_TELEFONO.source;

export function telefonoValido(telefono: string | undefined): boolean {
  return REGEX_TELEFONO.test((telefono ?? '').trim());
}

@Component({
  selector: 'app-perfil',
  templateUrl: './perfil.component.html',
  styleUrls: ['./perfil.component.scss'],
  standalone: true,
  imports: [CommonModule, FormsModule],
})
export class PerfilComponent {
  headerService = inject(HeaderService);
  perfilService = inject(PerfilService);
  router = inject(Router)
  route = inject(ActivatedRoute);
  readonly patronTelefono = PATRON_TELEFONO;
  // Error del backend (400) al enviar el pedido, para mostrarlo junto al campo.
  errorTelefonoServidor = '';

  ngOnInit(): void {
    this.headerService.titulo.set('Perfil');
    if (this.perfilService.perfil()) {
      this.perfil = { ...this.perfilService.perfil()! }
    }
    this.errorTelefonoServidor = this.route.snapshot.queryParamMap.get('errorTelefono') ?? '';
    if (this.errorTelefonoServidor) {
      this.perfil.takeAway = true;
    }
  }
  perfil: Perfil = {
    nombre: '',
    direccion: '',
    detalleEntrega: '',
    takeAway: false,
    telefono: ''
  };
  guardarDatosPerfil(formulario: NgForm) {
    formulario.form.markAllAsTouched();
    if (formulario.invalid) {
      return;
    }

    this.perfil.telefono = (this.perfil.telefono ?? '').trim();
    this.perfilService.guardarDatos(this.perfil)
    this.router.navigate(["/carrito"])
  }

  navigateToAdmin() {
    this.router.navigate(['/admin']);
  }


}
