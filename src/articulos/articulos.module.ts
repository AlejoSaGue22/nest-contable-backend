import { Module } from '@nestjs/common';
import { ArticulosService } from './articulos.service';
import { ArticulosController } from './articulos.controller';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Articulo } from './entities/articulos.entity';
import { CuentaContable } from 'src/cuentas/entities/cuenta.entity';
import { UnidadMedida } from 'src/core/catalogs/entities/unidad-medida.entity';
import { CategoriaArticulo } from 'src/core/catalogs/entities/categorias-articulos-entity';
import { Impuesto } from 'src/settings/impuestos/entities/impuesto.entity';
import { ItemsFacturaVenta } from 'src/facturas-ventas/entities/items-facturas-venta.entity';
import { FacturaCompraDetalle } from 'src/facturas-compras/entities/factura-compra-detalle.entity';
import { DocumentoSoporteDetalle } from 'src/documentos-soportes/entities/documento-soporte-detalle.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Articulo,
      CuentaContable,
      UnidadMedida,
      CategoriaArticulo,
      Impuesto,
      ItemsFacturaVenta,
      FacturaCompraDetalle,
      DocumentoSoporteDetalle,
    ]),
  ],
  controllers: [ArticulosController],
  providers: [ArticulosService],
  exports: [ArticulosService, TypeOrmModule],
})
export class ArticulosModule { }
