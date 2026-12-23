import { BadRequestException } from '@nestjs/common';

export class DateUtil {
  /**
   * Parsea una fecha en formato string (DD/MM/YYYY o YYYY-MM-DD) a un objeto Date,
   * forzando la hora a medio día (T12:00:00) para evitar desfases de zona horaria 
   * que puedan causar que la fecha se guarde como el día anterior.
   */
  static parseLocalSafely(dateStr: string): Date {
    if (dateStr.includes('/')) {
      const [day, month, year] = dateStr.split('/');
      return new Date(`${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}T12:00:00`);
    }

    // Si ya viene en formato YYYY-MM-DD
    const isoDate = dateStr.includes('T') ? dateStr.split('T')[0] : dateStr;
    return new Date(`${isoDate}T12:00:00`);
  }

  /**
   * Valida y normaliza una fecha de negocio sin pasar por Date.parse().
   * Las columnas PostgreSQL de tipo `date` deben recibir exclusivamente
   * YYYY-MM-DD; Date.parse acepta formatos ambiguos y años extendidos.
   */
  static normalizeDateOnly(value: string, field = 'fecha'): string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new BadRequestException(`${field} debe tener el formato YYYY-MM-DD`);
    }

    const [year, month, day] = value.split('-').map(Number);
    // No se restringe el año a un rango fijo: el sistema debe seguir
    // funcionando cuando llegue el año 2100 o cualquier otro año de cuatro
    // dígitos soportado por PostgreSQL. Se valida el calendario, no la época.
    const candidate = new Date(0);
    candidate.setUTCHours(0, 0, 0, 0);
    candidate.setUTCFullYear(year, month - 1, day);
    if (
      candidate.getUTCFullYear() !== year ||
      candidate.getUTCMonth() !== month - 1 ||
      candidate.getUTCDate() !== day
    ) {
      throw new BadRequestException(`${field} no es una fecha válida`);
    }

    return value;
  }

  static normalizeOptionalDateOnly(value: string | null | undefined, field: string): string | null {
    if (value === undefined || value === null || value.trim() === '') return null;
    return this.normalizeDateOnly(value, field);
  }
}
