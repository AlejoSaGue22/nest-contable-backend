import { CarteraNotaService } from './cartera-nota.service';
import { FacturasVenta } from 'src/facturas-ventas/entities/facturas-venta.entity';
import { NotaAjuste } from '../entities/notas-ajuste.entity';
import { TipoNota } from '../enums/notas-ajuste.enum';
import { PaymentStatus } from 'src/pagos/enums/pago.enum';

describe('CarteraNotaService', () => {
  let service: CarteraNotaService;

  beforeEach(() => {
    service = new CarteraNotaService();
  });

  function createMockManager(factura: Partial<FacturasVenta>) {
    const facturaUpdates: any[] = [];
    const notaUpdates: any[] = [];
    const manager: any = {
      findOne: jest.fn(async (entity: any) => {
        if (entity === FacturasVenta) return { ...factura };
        return null;
      }),
      update: jest.fn(async (entity: any, _where: any, payload: any) => {
        if (entity === FacturasVenta) facturaUpdates.push(payload);
        if (entity === NotaAjuste) notaUpdates.push(payload);
      }),
    };
    return { manager, facturaUpdates, notaUpdates };
  }

  it('caso FE8 producción: factura $450k pagada $450k + NC anulación $450k con esReembolsoAbono=true mantiene saldo $0', async () => {
    const { manager, facturaUpdates, notaUpdates } = createMockManager({
      id: 'fe8',
      comprobante_completo: 'FE8',
      total: 450000,
      totalPagado: 450000,
      saldoPendiente: 0,
      paymentStatus: PaymentStatus.PAID,
    });

    const aplicado = await service.aplicar(manager, {
      id: 'nc1',
      tipo: TipoNota.CREDITO,
      numeroCompleto: 'NC1',
      facturaOriginalId: 'fe8',
      total: 450000,
      esReembolsoAbono: true,
      saldoAplicado: false,
    } as NotaAjuste);

    expect(aplicado).toBe(0);
    // No revive saldo pendiente ni cambia a PENDING/OVERDUE
    expect(facturaUpdates).toHaveLength(0);
    expect(notaUpdates).toEqual([{ saldoAplicado: true, valorAplicadoCartera: 0 }]);
  });

  it('factura crédito sin pagos ($450k) + NC anulación $450k deja saldo $0 y PAID', async () => {
    const { manager, facturaUpdates, notaUpdates } = createMockManager({
      id: 'fe1',
      comprobante_completo: 'FE1',
      total: 450000,
      totalPagado: 0,
      saldoPendiente: 450000,
      paymentStatus: PaymentStatus.PENDING,
    });

    const aplicado = await service.aplicar(manager, {
      id: 'nc1',
      tipo: TipoNota.CREDITO,
      numeroCompleto: 'NC1',
      facturaOriginalId: 'fe1',
      total: 450000,
      esReembolsoAbono: false,
      saldoAplicado: false,
    } as NotaAjuste);

    expect(aplicado).toBe(450000);
    expect(facturaUpdates).toEqual([
      { totalPagado: 450000, saldoPendiente: 0, paymentStatus: PaymentStatus.PAID },
    ]);
    expect(notaUpdates).toEqual([{ saldoAplicado: true, valorAplicadoCartera: 450000 }]);
  });

  it('abono parcial $200k (saldo $250k) + NC anulación $450k con esReembolsoAbono=true salda la factura ($0)', async () => {
    const { manager, facturaUpdates, notaUpdates } = createMockManager({
      id: 'fe2',
      comprobante_completo: 'FE2',
      total: 450000,
      totalPagado: 200000,
      saldoPendiente: 250000,
      paymentStatus: PaymentStatus.PARTIAL,
    });

    const aplicado = await service.aplicar(manager, {
      id: 'nc2',
      tipo: TipoNota.CREDITO,
      numeroCompleto: 'NC2',
      facturaOriginalId: 'fe2',
      total: 450000,
      esReembolsoAbono: true,
      saldoAplicado: false,
    } as NotaAjuste);

    expect(aplicado).toBe(250000);
    expect(facturaUpdates).toEqual([
      { totalPagado: 450000, saldoPendiente: 0, paymentStatus: PaymentStatus.PAID },
    ]);
    expect(notaUpdates).toEqual([{ saldoAplicado: true, valorAplicadoCartera: 250000 }]);
  });

  it('abono parcial $200k (saldo $250k) + NC parcial $100k con esReembolsoAbono=true conserva saldo $250k', async () => {
    const { manager, facturaUpdates, notaUpdates } = createMockManager({
      id: 'fe3',
      comprobante_completo: 'FE3',
      total: 450000,
      totalPagado: 200000,
      saldoPendiente: 250000,
      paymentStatus: PaymentStatus.PARTIAL,
    });

    const aplicado = await service.aplicar(manager, {
      id: 'nc3',
      tipo: TipoNota.CREDITO,
      numeroCompleto: 'NC3',
      facturaOriginalId: 'fe3',
      total: 100000,
      esReembolsoAbono: true,
      saldoAplicado: false,
    } as NotaAjuste);

    expect(aplicado).toBe(0);
    expect(facturaUpdates).toHaveLength(0);
    expect(notaUpdates).toEqual([{ saldoAplicado: true, valorAplicadoCartera: 0 }]);
  });

  it('abono parcial $200k (saldo $250k) + NC $300k con esReembolsoAbono=true deja saldo $150k', async () => {
    const { manager, facturaUpdates, notaUpdates } = createMockManager({
      id: 'fe4',
      comprobante_completo: 'FE4',
      total: 450000,
      totalPagado: 200000,
      saldoPendiente: 250000,
      paymentStatus: PaymentStatus.PARTIAL,
    });

    const aplicado = await service.aplicar(manager, {
      id: 'nc4',
      tipo: TipoNota.CREDITO,
      numeroCompleto: 'NC4',
      facturaOriginalId: 'fe4',
      total: 300000,
      esReembolsoAbono: true,
      saldoAplicado: false,
    } as NotaAjuste);

    expect(aplicado).toBe(100000);
    expect(facturaUpdates).toEqual([
      { totalPagado: 300000, saldoPendiente: 150000, paymentStatus: PaymentStatus.PARTIAL },
    ]);
    expect(notaUpdates).toEqual([{ saldoAplicado: true, valorAplicadoCartera: 100000 }]);
  });

  it('revertir NC con esReembolsoAbono=true revierte exactamente lo aplicado a cartera', async () => {
    const { manager, facturaUpdates, notaUpdates } = createMockManager({
      id: 'fe2',
      comprobante_completo: 'FE2',
      total: 450000,
      totalPagado: 450000,
      saldoPendiente: 0,
      paymentStatus: PaymentStatus.PAID,
    });

    const reversado = await service.revertir(manager, {
      id: 'nc2',
      tipo: TipoNota.CREDITO,
      numeroCompleto: 'NC2',
      facturaOriginalId: 'fe2',
      total: 450000,
      esReembolsoAbono: true,
      saldoAplicado: true,
      valorAplicadoCartera: 250000,
    } as NotaAjuste);

    expect(reversado).toBe(250000);
    expect(facturaUpdates).toEqual([
      { totalPagado: 200000, saldoPendiente: 250000, paymentStatus: PaymentStatus.PARTIAL },
    ]);
    expect(notaUpdates).toEqual([{ saldoAplicado: false, valorAplicadoCartera: 0 }]);
  });

  it('ND adiciona saldo pendiente y revertir lo restaura', async () => {
    const { manager, facturaUpdates, notaUpdates } = createMockManager({
      id: 'fe5',
      comprobante_completo: 'FE5',
      total: 450000,
      totalPagado: 450000,
      saldoPendiente: 0,
      paymentStatus: PaymentStatus.PAID,
    });

    const aplicado = await service.aplicar(manager, {
      id: 'nd1',
      tipo: TipoNota.DEBITO,
      numeroCompleto: 'ND1',
      facturaOriginalId: 'fe5',
      total: 50000,
      saldoAplicado: false,
    } as NotaAjuste);

    expect(aplicado).toBe(50000);
    expect(facturaUpdates).toEqual([
      { totalPagado: 400000, saldoPendiente: 50000, paymentStatus: PaymentStatus.PARTIAL },
    ]);
    expect(notaUpdates).toEqual([{ saldoAplicado: true, valorAplicadoCartera: 50000 }]);
  });
});

