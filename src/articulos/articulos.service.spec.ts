import { BadRequestException } from '@nestjs/common';
import { ArticulosService } from './articulos.service';

describe('ArticulosService.remove', () => {
  const createQueryBuilderMock = (exists: boolean) => {
    const qb = {
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getExists: jest.fn().mockResolvedValue(exists),
    };
    return {
      createQueryBuilder: jest.fn().mockReturnValue(qb),
      qb,
    };
  };

  const buildService = (opts: {
    articuloExists?: boolean;
    enFacturaVenta?: boolean;
    enFacturaCompra?: boolean;
    enDocumentoSoporte?: boolean;
  }) => {
    const articulosRepository = {
      findOneBy: jest.fn().mockResolvedValue(
        opts.articuloExists === false
          ? null
          : { id: 'art-1', unidadmedida: '1' },
      ),
      softDelete: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    const itemsFacturaVentaRepository = createQueryBuilderMock(
      opts.enFacturaVenta ?? false,
    );
    const facturaCompraDetalleRepository = createQueryBuilderMock(
      opts.enFacturaCompra ?? false,
    );
    const documentoSoporteDetalleRepository = createQueryBuilderMock(
      opts.enDocumentoSoporte ?? false,
    );

    const service = new ArticulosService(
      articulosRepository as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      itemsFacturaVentaRepository as any,
      facturaCompraDetalleRepository as any,
      documentoSoporteDetalleRepository as any,
    );

    return {
      service,
      articulosRepository,
      itemsFacturaVentaRepository,
      facturaCompraDetalleRepository,
      documentoSoporteDetalleRepository,
    };
  };

  it('permite eliminar el artículo cuando no existe en ninguna factura', async () => {
    const { service, articulosRepository } = buildService({});

    const result = await service.remove('art-1');

    expect(articulosRepository.softDelete).toHaveBeenCalledWith({ id: 'art-1' });
    expect(result).toEqual({ affected: 1 });
  });

  it('bloquea la eliminación cuando el artículo existe en una factura de venta', async () => {
    const { service, articulosRepository } = buildService({
      enFacturaVenta: true,
    });

    await expect(service.remove('art-1')).rejects.toThrow(BadRequestException);
    await expect(service.remove('art-1')).rejects.toThrow(
      'No se puede eliminar el artículo porque está asociado a facturas de venta.',
    );
    expect(articulosRepository.softDelete).not.toHaveBeenCalled();
  });

  it('bloquea la eliminación cuando el artículo existe en una factura de compra', async () => {
    const { service, articulosRepository } = buildService({
      enFacturaCompra: true,
    });

    await expect(service.remove('art-1')).rejects.toThrow(
      'No se puede eliminar el artículo porque está asociado a facturas de compra.',
    );
    expect(articulosRepository.softDelete).not.toHaveBeenCalled();
  });

  it('bloquea la eliminación cuando el artículo existe en un documento soporte', async () => {
    const { service, articulosRepository } = buildService({
      enDocumentoSoporte: true,
    });

    await expect(service.remove('art-1')).rejects.toThrow(
      'No se puede eliminar el artículo porque está asociado a documentos soporte.',
    );
    expect(articulosRepository.softDelete).not.toHaveBeenCalled();
  });

  it('lista todos los tipos de factura cuando el artículo existe en varios', async () => {
    const { service, articulosRepository } = buildService({
      enFacturaVenta: true,
      enFacturaCompra: true,
    });

    await expect(service.remove('art-1')).rejects.toThrow(
      'No se puede eliminar el artículo porque está asociado a facturas de venta, facturas de compra.',
    );
    expect(articulosRepository.softDelete).not.toHaveBeenCalled();
  });

  it('lanza error si el artículo no existe', async () => {
    const { service, articulosRepository } = buildService({
      articuloExists: false,
    });

    await expect(service.remove('inexistente')).rejects.toThrow(
      'Articulo no encontrado',
    );
    expect(articulosRepository.softDelete).not.toHaveBeenCalled();
  });
});
