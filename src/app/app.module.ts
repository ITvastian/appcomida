import { NgModule } from '@angular/core';
import { registerLocaleData } from '@angular/common';
import localeEsAr from '@angular/common/locales/es-AR';
import { BrowserModule } from '@angular/platform-browser';
import { BrowserAnimationsModule } from '@angular/platform-browser/animations';
import { AppRoutingModule } from './app-routing.module';
import { AppComponent } from './app.component';
import { TabsComponent } from './core/components/tabs/tabs.component';
import { HeaderComponent } from './core/components/header/header.component';
import { provideHttpClient, withInterceptors, withInterceptorsFromDi } from '@angular/common/http';
import { sesionMesaInterceptor } from './core/interceptors/sesion-mesa.interceptor';

registerLocaleData(localeEsAr);


@NgModule({
  declarations: [
    AppComponent,
    TabsComponent,
  ],
  bootstrap: [AppComponent],
  imports: [
    BrowserModule,
    BrowserAnimationsModule,
    AppRoutingModule,
    HeaderComponent, // ← HeaderComponent es standalone
  ],
  providers: [provideHttpClient(withInterceptorsFromDi(), withInterceptors([sesionMesaInterceptor]))]
})
export class AppModule { }
