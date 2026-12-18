import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Articulo } from './entities/articulos.entity';
import { Repository } from 'typeorm';
import { PaginatioDto } from 'src/common/dtos/pagination.dto';
import { CreateArticuloDto } from './dto/create-articulos.dto';
import { UpdateArticuloDto } from './dto/update-articulos.dto';
import { InternalServerErrorException } from '@nestjs/common';
import { CuentaContable } from 'src/cuentas/entities/cuenta.entity';
import { UnidadMedida } from 'src/core/catalogs/entities/unidad-medida.entity';
import { CategoriaArticulo } from 'src/core/catalogs/entities/categorias-articulos-entity';
import { Impuesto } from 'src/settings/impuestos/entities/impuesto.entity';
import { ItemsFacturaVenta } from 'src/facturas-ventas/entities/items-facturas-venta.entity';
import { FacturaCompraDetalle } from 'src/facturas-compras/entities/factura-compra-detalle.entity';
import { DocumentoSoporteDetalle } from 'src/documentos-soportes/entities/documento-soporte-detalle.entity';
import { tipoCategoria } from 'src/common/constants/categorias-articulos.config';
import { nextSequentialNumber } from 'src/common/utils/numbering.util';

const ARTICLE_SEARCH_TEXT = `TRANSLATE(LOWER(COALESCE(
  COALESCE(articulo.nombre, '') || CHR(1) || COALESCE(articulo.codigo, ''),
  ''
)), 'áéíóúüñ', 'aeiouun')`;

@Injectable()
export class ArticulosService {
  constructor(
    @InjectRepository(Articulo)
    private readonly articulosRepository: Repository<Articulo>,

    @InjectRepository(UnidadMedida)
    private readonly unidadesRepository: Repository<UnidadMedida>,

    @InjectRepository(CuentaContable)
    private readonly cuentasRepository: Repository<CuentaContable>,

    @InjectRepository(CategoriaArticulo)
    private readonly categoriasRepository: Repository<CategoriaArticulo>,

    @InjectRepository(Impuesto)
    private readonly impuestosRepository: Repository<Impuesto>,

    @InjectRepository(ItemsFacturaVenta)
    private readonly itemsFacturaVentaRepository: Repository<ItemsFacturaVenta>,

    @InjectRepository(FacturaCompraDetalle)
    private readonly facturaCompraDetalleRepository: Repository<FacturaCompraDetalle>,

    @InjectRepository(DocumentoSoporteDetalle)
    private readonly documentoSoporteDetalleRepository: Repository<DocumentoSoporteDetalle>
  ) { }

  async createConCuentas(createArticuloDto: CreateArticuloDto, userId: string) {
    const categoria = await this.categoriasRepository.findOne({
      where: { id: createArticuloDto.categoria }  //cambiar para recibir el ID de la categoria
    });

    if (!categoria) {
      throw new BadRequestException('No existe la categoria especificada');
    }

    const unidadmedida = await this.unidadesRepository.findOne({
      where: { id: createArticuloDto.unidadmedida }
    });

    if (!unidadmedida) {
      throw new BadRequestException('No existe la unidad de medida especificada');
    }

    if (!createArticuloDto.codigo) {
      const codigo = await this.generateCodigo(categoria.tipo);
      createArticuloDto.codigo = codigo;
    }

    // Crear artículo con cuentas automáticas
    const articulo = this.articulosRepository.create({
      ...createArticuloDto,
      isInventariable: categoria.tipo === 'SERVICIO' ? false : createArticuloDto.isInventariable,
      tipo: categoria.tipo,
      impuestoId: createArticuloDto.impuesto,
      fullNameCategoria: categoria.nombre,
      precio: createArticuloDto.precio || 0,
      precioventa2: createArticuloDto.precioventa2 || 0,
      categoriaArticuloId: categoria.id,
      unidadmedida: unidadmedida.id,
      unidadmedidaRel: unidadmedida,
      createdById: userId
    });

    return await this.articulosRepository.save(articulo);
  }

  async findAll(options: PaginatioDto) {
    const { venta_compra, search } = options;

    const queryBuilder = this.articulosRepository.createQueryBuilder('articulo');
    queryBuilder.leftJoinAndSelect('articulo.unidadmedidaRel', 'unidadmedidaRel');
    queryBuilder.leftJoinAndSelect('articulo.impuestoRel', 'impuestoRe');
    queryBuilder.leftJoinAndSelect('articulo.categoriaArticulo', 'categoriaArticulo');

    if (venta_compra === 'compra') {
      queryBuilder.andWhere('categoriaArticulo.codigo != :categoriaActivoFijo', {
        categoriaActivoFijo: 'activos-fijos',
      });
    } else if (venta_compra) {
      const tiposFiltro: Record<string, string[]> = {
        'costo': ['COSTO', 'GASTO'],
        'venta': ['VENTA', 'SERVICIO'],
      };

      const tiposAFiltrar = tiposFiltro[venta_compra];

      if (tiposAFiltrar) {
        queryBuilder.andWhere('articulo.tipo IN (:...tipos)', { tipos: tiposAFiltrar });
      } else {
        queryBuilder.andWhere('articulo.tipo = :tipo', { tipo: venta_compra });
      }
    }

    if (search?.trim()) {
      const normalizedSearch = search.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      queryBuilder.andWhere(`${ARTICLE_SEARCH_TEXT} LIKE :search`, {
        search: `%${normalizedSearch}%`,
      });
    }

    if (options.isActive === 'true' || options.isActive === 'false') {
      queryBuilder.andWhere('articulo.isActive = :isActive', {
        isActive: options.isActive === 'true',
      });
    }

    if (options.categoriaArticuloId?.trim()) {
      queryBuilder.andWhere('categoriaArticulo.id = :categoriaArticuloId', {
        categoriaArticuloId: options.categoriaArticuloId.trim(),
      });
    }

    const offset = Math.max(0, Number(options.offset) || 0);
    const requestedLimit = Number(options.limit) || 10;
    const limit = [10, 25, 50, 100, 500, 1000].includes(requestedLimit) ? requestedLimit : 10;

    queryBuilder.take(limit);
    queryBuilder.skip(offset);
    queryBuilder.orderBy('articulo.id', 'DESC');

    const articulos = await queryBuilder.getMany();
    const totalArticulos = await queryBuilder.getCount();

    const articulosMap = articulos.map((cli, indx) => {
      return {
        ...cli,
        iva_percent: cli.impuestoRel.tarifa + '%',
        rete_percent: cli.retencion + '%',
        unidadmedida: cli.unidadmedidaRel.id.toString(),
        estado: cli.isActive == true ? 'Activo' : 'Inactivo',
        ind: (indx + 1).toString()
      }
    });

    return {
      count: totalArticulos,
      pages: Math.ceil(totalArticulos / limit),
      articulos: articulosMap
    }
  }

  async findAllV2(options: PaginatioDto) {
    const { limit = 10, offset = 0 } = options;

    const articulos = await this.articulosRepository.find({
      take: limit,
      skip: offset
    });

    const totalArticulos = await this.articulosRepository.count();

    const articulosMap = articulos.map((cli, indx) => {
      return {
        ...cli,
        iva_percent: cli.impuestoRel.tarifa + '%',
        rete_percent: cli.retencion + '%',
        estado: cli.isActive == true ? 'Activo' : 'Inactivo',
        ind: (indx + 1).toString()
      }
    });

    return {
      count: totalArticulos,
      pages: Math.ceil(totalArticulos / limit),
      articulos: articulosMap
    }
  }

  async findOne(id: string) {
    const articulo = await this.articulosRepository.findOneBy({ id })

    if (!articulo) {
      throw new BadRequestException('Articulo no encontrado');
    }

    const articuloMap = {
      ...articulo,
      unidadmedida: articulo.unidadmedida.toString(),
    }

    return articuloMap;
  }

  async update(id: string, updateArticuloDto: UpdateArticuloDto) {
    const articulo = await this.findOne(id);

    if (updateArticuloDto.categoria && String(updateArticuloDto.categoria) !== String(articulo.categoriaArticuloId)) {
      const categoria = await this.categoriasRepository.findOne({
        where: { id: updateArticuloDto.categoria }
      });

      if (!categoria) {
        throw new BadRequestException('Categoría inválida');
      }

      articulo.tipo = categoria.tipo;
      articulo.fullNameCategoria = categoria.nombre;
      articulo.categoriaArticuloId = String(categoria.id);
      articulo.categoriaArticulo = categoria;
    }

    if (updateArticuloDto.impuesto) {
      const impuesto = await this.impuestosRepository.findOne({
        where: { id: updateArticuloDto.impuesto }
      });
      if (!impuesto) {
        throw new BadRequestException('Impuesto inválido');
      }
      articulo.impuestoId = updateArticuloDto.impuesto;
      articulo.impuestoRel = impuesto;
    }

    if (updateArticuloDto.unidadmedida) {
      const unidad = await this.unidadesRepository.findOne({
        where: { id: updateArticuloDto.unidadmedida }
      });
      if (!unidad) {
        throw new BadRequestException('Unidad de medida inválida');
      }
      articulo.unidadmedida = updateArticuloDto.unidadmedida;
      articulo.unidadmedidaRel = unidad;
    }

    if (updateArticuloDto.isInventariable !== undefined || articulo.tipo === 'SERVICIO') {
      articulo.isInventariable = articulo.tipo === 'SERVICIO' ? false : (updateArticuloDto.isInventariable ?? articulo.isInventariable);
    }

    const updatedArticulo = this.articulosRepository.merge(articulo, updateArticuloDto);
    return await this.articulosRepository.save(updatedArticulo);
  }

  async toggleStatus(id: string) {
    const articulo = await this.findOne(id);
    articulo.isActive = !articulo.isActive;
    return await this.articulosRepository.save(articulo);
  }

  async remove(id: string) {
    await this.findOne(id);

    const [enFacturaVenta, enFacturaCompra, enDocumentoSoporte] = await Promise.all([
      this.itemsFacturaVentaRepository
        .createQueryBuilder('item')
        .innerJoin('item.factura', 'factura')
        .where('item.articuloId = :articuloId', { articuloId: id })
        .getExists(),
      this.facturaCompraDetalleRepository
        .createQueryBuilder('detalle')
        .innerJoin('detalle.facturaCompra', 'facturaCompra')
        .where('detalle.articuloId = :articuloId', { articuloId: id })
        .getExists(),
      this.documentoSoporteDetalleRepository
        .createQueryBuilder('detalle')
        .innerJoin('detalle.documentoSoporte', 'documentoSoporte')
        .where('detalle.articuloId = :articuloId', { articuloId: id })
        .getExists(),
    ]);

    const documentosAsociados: string[] = [];
    if (enFacturaVenta) documentosAsociados.push('facturas de venta');
    if (enFacturaCompra) documentosAsociados.push('facturas de compra');
    if (enDocumentoSoporte) documentosAsociados.push('documentos soporte');

    if (documentosAsociados.length > 0) {
      throw new BadRequestException(
        `No se puede eliminar el artículo porque está asociado a ${documentosAsociados.join(', ')}.`,
      );
    }

    return await this.articulosRepository.softDelete({ id });
  }

  async generateCodigo(tipo: tipoCategoria): Promise<string> {
    const tipoArticulo = tipo === 'VENTA' ? 'V' : tipo === 'COSTO' ? 'C' : tipo === 'GASTO' ? 'G' : 'S';
    const numero = await nextSequentialNumber(this.articulosRepository.manager, 'articulo:codigo');
    return `${tipoArticulo}-${numero.padStart(6, '0')}`;
  }

}
