import { Injectable, Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { NotaAjuste } from '../entities/notas-ajuste.entity';
import { TipoNota } from '../enums/notas-ajuste.enum';
import { FacturasVenta } from 'src/facturas-ventas/entities/facturas-venta.entity';
import { PaymentStatus } from 'src/pagos/enums/pago.enum';
import { MathUtil } from 'src/common/utils/math.util';

/**
 * Sincronización de cartera al aceptar/anular Nota Crédito/Débito.
 *
 * Invariante del sistema: saldoPendiente = total − totalPagado
 * (pagos.service la recomputa así en cada cobro). Por eso el efecto de la
 * nota vive en `totalPagado` y NO como ajuste directo del saldo: un cobro
 * posterior no borra el efecto de la nota.
 *
 * - NC normal: el cliente debe menos → totalPagado += min(totalNC, saldo).
 *   Si el saldo es 0 (factura ya pagada), no se mueve cartera: la NC queda
 *   como saldo a favor documentado y el reembolso en efectivo es un evento
 *   aparte (fuera de alcance v1).
 * - NC con esReembolsoAbono: la NC reduce la factura en `totalNC` y a la vez
 *   se reembolsa al cliente `reembolso = min(totalNC, totalPagado)` de su abono
 *   previo. El efecto neto sobre el saldo pendiente es:
 *     creditoNeto = totalNC − reembolso (>= 0)
 *     aplicado = min(creditoNeto, saldo) → totalPagado += aplicado.
 *   Ejemplos:
 *     · Factura $450k pagada $450k (saldo $0) + NC $450k reembolso → saldo $0 (PAID).
 *     · Factura $450k abonada $200k (saldo $250k) + NC $450k reembolso → saldo $0 (PAID).
 *     · Factura $450k abonada $200k (saldo $250k) + NC $100k reembolso → saldo $250k.
 * - ND: el cliente debe más → totalPagado −= totalND y el saldo sube.
 *   Sin tope superior: una ND sobre factura pagada genera saldo a cobrar.
 *   `totalPagado` puede quedar negativo; es consistente con el invariante.
 * - Idempotencia: `saldoAplicado` + `valorAplicadoCartera` (reversa exacta).
 */
@Injectable()
export class CarteraNotaService {
  private readonly logger = new Logger(CarteraNotaService.name);

  /** Aplica la NC/ND a la cartera. Retorna el valor aplicado (0 si no aplicó). */
  async aplicar(manager: EntityManager, nota: NotaAjuste): Promise<number> {
    if (nota.saldoAplicado) {
      return Number(nota.valorAplicadoCartera ?? 0);
    }
    const factura = await manager.findOne(FacturasVenta, {
      where: { id: nota.facturaOriginalId },
    });
    if (!factura) {
      this.logger.warn(`Cartera: factura ${nota.facturaOriginalId} no encontrada, se omite`);
      return 0;
    }

    if (nota.tipo === TipoNota.DEBITO) {
      return this.aplicarDebito(manager, nota, factura);
    }

    const totalNC = Number(nota.total);
    const pagadoActual = Number(factura.totalPagado);
    const saldoActual = Math.max(0, Number(factura.saldoPendiente));
    const reembolso = nota.esReembolsoAbono
      ? Math.min(totalNC, Math.max(0, pagadoActual))
      : 0;
    const creditoNeto = Math.max(0, MathUtil.sub(totalNC, reembolso));
    const aplicado = Math.min(creditoNeto, saldoActual);

    if (aplicado > 0) {
      const nuevoPagado = MathUtil.sum(pagadoActual, aplicado);
      await this.guardar(manager, factura, nuevoPagado);
      this.logger.log(
        `Cartera: NC ${nota.numeroCompleto} acredita $${aplicado} a ${factura.comprobante_completo}` +
        (reembolso > 0 ? ` (reembolso abono: $${reembolso})` : ''),
      );
    } else {
      this.logger.log(
        `Cartera: NC ${nota.numeroCompleto} sobre ${factura.comprobante_completo} no reduce saldo adicional ` +
        `(saldo: $${saldoActual}, reembolso: $${reembolso})`,
      );
    }

    await manager.update(
      NotaAjuste,
      { id: nota.id },
      { saldoAplicado: true, valorAplicadoCartera: aplicado },
    );
    return aplicado;
  }

  /**
   * ND: el cliente debe más → totalPagado −= totalND y el saldo sube.
   * Sin tope superior (una ND sobre factura pagada genera saldo a cobrar).
   */
  private async aplicarDebito(manager: EntityManager, nota: NotaAjuste, factura: FacturasVenta): Promise<number> {
    const totalND = Number(nota.total);
    if (!(totalND > 0)) {
      this.logger.log(
        `Cartera: ND ${nota.numeroCompleto} con total 0, no mueve cartera`,
      );
      return 0;
    }

    const nuevoPagado = MathUtil.sub(Number(factura.totalPagado), totalND);
    await this.guardar(manager, factura, nuevoPagado);
    this.logger.log(
      `Cartera: ND ${nota.numeroCompleto} adiciona $${totalND} a ${factura.comprobante_completo}`,
    );

    await manager.update(
      NotaAjuste,
      { id: nota.id },
      { saldoAplicado: true, valorAplicadoCartera: totalND },
    );
    return totalND;
  }

  /** Revierte la aplicación (al anular la NC/ND). Retorna el valor reversado. */
  async revertir(manager: EntityManager, nota: NotaAjuste): Promise<number> {
    if (!nota.saldoAplicado) {
      return 0;
    }
    const factura = await manager.findOne(FacturasVenta, {
      where: { id: nota.facturaOriginalId },
    });
    if (!factura) {
      this.logger.warn(`Cartera: factura ${nota.facturaOriginalId} no encontrada, se omite reversa`);
      return 0;
    }

    const aplicado = Number(nota.valorAplicadoCartera ?? 0);
    const pagado = Number(factura.totalPagado);
    const nuevoPagado = nota.tipo === TipoNota.DEBITO
      ? MathUtil.sum(pagado, aplicado)
      : Math.max(0, MathUtil.sub(pagado, aplicado));
    await this.guardar(manager, factura, nuevoPagado);

    await manager.update(
      NotaAjuste,
      { id: nota.id },
      { saldoAplicado: false, valorAplicadoCartera: 0 },
    );
    this.logger.log(
      `Cartera: reversa de ${nota.tipo === TipoNota.DEBITO ? 'ND' : 'NC'} ${nota.numeroCompleto} por $${aplicado} en ${factura.comprobante_completo}`,
    );
    return aplicado;
  }

  private async guardar(manager: EntityManager, factura: FacturasVenta, totalPagado: number) {
    const saldo = Math.max(0, MathUtil.sub(Number(factura.total), totalPagado));
    const paymentStatus =
      saldo === 0
        ? PaymentStatus.PAID
        : totalPagado > 0
          ? PaymentStatus.PARTIAL
          : PaymentStatus.PENDING;
    await manager.update(
      FacturasVenta,
      { id: factura.id },
      { totalPagado, saldoPendiente: saldo, paymentStatus },
    );
  }
}
