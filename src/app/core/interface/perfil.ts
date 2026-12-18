export interface Perfil{
  nombre: string,
  direccion: string
  detalleEntrega: string,
  takeAway?: boolean;
  // Obligatorio en Take Away: el local lo usa para avisar cuando el pedido está listo.
  telefono?: string;
}
