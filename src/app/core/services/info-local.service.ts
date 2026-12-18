import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, catchError, map, of, shareReplay } from 'rxjs';
import { ApiConfigService } from './api-config.service';

export interface HorarioLocal {
  label: string;
  value: string;
}

export interface WifiLocal {
  ssid: string;
  password?: string;
}

/** GET /public/store-info */
export interface InfoLocal {
  name: string;
  description?: string;
  whatsapp?: string;
  address?: string;
  hours?: HorarioLocal[];
  instagram?: string;
  // Se muestra en /entrada, no en el modal del header.
  wifi?: WifiLocal | null;
}

@Injectable({
  providedIn: 'root',
})
export class InfoLocalService {
  private readonly http = inject(HttpClient);
  private readonly apiConfig = inject(ApiConfigService);

  // Una consulta por local: la usan el header y la entrada.
  private cache = new Map<string, Observable<InfoLocal | null>>();

  getInfo(tenantId: string): Observable<InfoLocal | null> {
    if (!tenantId) {
      return of(null);
    }
    let info$ = this.cache.get(tenantId);
    if (!info$) {
      info$ = this.http
        .get<InfoLocal>(this.apiConfig.api('/public/store-info'), { params: { tenantId } })
        .pipe(
          map((info) => info ?? null),
          catchError((error) => {
            console.warn('No se pudo consultar la información del local:', error);
            // Sin cachear el error: se reintenta la próxima vez.
            this.cache.delete(tenantId);
            return of(null);
          }),
          shareReplay(1)
        );
      this.cache.set(tenantId, info$);
    }
    return info$;
  }

  linkWhatsapp(info: InfoLocal, mensaje = 'Hola! Te escribo desde la app.'): string | null {
    // wa.me pide el número internacional solo con dígitos.
    const numero = (info.whatsapp ?? '').replace(/\D/g, '');
    return numero ? `https://wa.me/${numero}?text=${encodeURIComponent(mensaje)}` : null;
  }

  linkMapa(info: InfoLocal): string | null {
    return info.address
      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(info.address)}`
      : null;
  }

  linkInstagram(info: InfoLocal): string | null {
    const usuario = this.usuarioInstagram(info);
    return usuario ? `https://www.instagram.com/${usuario}/` : null;
  }

  /** Acepta "dyno", "@dyno", "dyno/" o la URL completa y devuelve solo el usuario. */
  usuarioInstagram(info: InfoLocal): string {
    const valor = (info.instagram ?? '')
      .trim()
      .replace(/^https?:\/\/(www\.)?instagram\.com\//i, '')
      .replace(/^@/, '')
      .split(/[/?#]/)[0];
    // Los usuarios de Instagram solo tienen letras, números, puntos y guiones bajos.
    return /^[A-Za-z0-9._]+$/.test(valor) ? valor : '';
  }
}
