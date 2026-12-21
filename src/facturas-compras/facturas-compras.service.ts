import { BadRequestException, Injectable, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import { CreateFacturaCompraDto } from './dto/create-factura-compra.dto';
import { InjectRepository } from '@nestjs/typeorm';
import { FacturaCompra, GastoEstado } from './entities/factura-compra.entity';
import { Brackets, DataSource, QueryRunner, Repository, In } from 'typeorm';
import { Pago } from 'src/pagos/entities/pago.entity';
import { PaymentStatus, MedioPago, AnticipoEstado } from 'src/pagos/enums/pago.enum';
import { Proveedor } from 'src/proveedores/entities/proveedor.entity';
import { Articulo } from 'src/articulos/entities/articulos.entity';
import { AsientosContablesService } from 'src/asientos-contables/asientos-contables.service';
import { TipoAsiento } from 'src/asientos-contables/entities/asientos-contable.entity';
import { ContabilizacionEngine } from 'src/asientos-contables/engine/contabilizacion.engine';
import { FacturaCompraDetalle } from './entities/factura-compra-detalle.entity';
import { UpdateFacturaCompraDto } from './dto/update-factura-compra.dto';
import { CreateFacturaCompraItemDto } from './dto/create-items-factura-compra.dto';
import { FormaPago } from 'src/facturas-ventas/enums/factura-venta.enum';
import { ComprasFilterDto } from './dto/compras-filter.dto';
import { MathUtil } from 'src/common/utils/math.util';
import { MetodoPago } from 'src/core/catalogs/entities/metodo-pago.entity';
import { Impuesto } from 'src/settings/impuestos/entities/impuesto.entity';
import { PagosService } from 'src/pagos/pagos.service';
import { Anticipo } from 'src/pagos/entities/anticipo.entity';
import { AnticipoAplicacion, AplicacionEstado } from 'src/pagos/entities/anticipo-aplicacion.entity';
import { ParametrizacionContableService } from 'src/settings/parametrizacion-contable/parametrizacion-contable.service';
import { CuentaContable } from 'src/cuentas/entities/cuenta.entity';
import { NotaAjusteCompra } from 'src/notas-ajuste-compras/entities/notas-ajuste-compra.entity';
import { EstadoNotaCompra, TipoNotaCompra } from 'src/notas-ajuste-compras/enums/notas-ajuste-compra.enum';
import { AdvertenciaInventario, InventarioService, ResultadoKardex } from 'src/inventario/inventario.service';
import { DocumentoInventario } from 'src/inventario/entities/movimiento-inventario.entity';
import { nextSequentialNumber } from 'src/common/utils/numbering.util';
import { DateUtil } from 'src/common/utils/date.util';


@Injectable()
export class FacturasComprasService {
    private readonly logger = new Logger(FacturasComprasService.name);

    constructor(
        @InjectRepository(FacturaCompra)
        private facturaCompraRepository: Repository<FacturaCompra>,

        @InjectRepository(FacturaCompraDetalle)
        private itemsFacturaCompraRepository: Repository<FacturaCompraDetalle>,

        @InjectRepository(Proveedor)
        private proveedorRepository: Repository<Proveedor>,

        @InjectRepository(Articulo)
        private articuloRepository: Repository<Articulo>,

        @InjectRepository(Impuesto)
        private impuestoRepository: Repository<Impuesto>,

        @InjectRepository(NotaAjusteCompra)
        private readonly notaAjusteCompraRepository: Repository<NotaAjusteCompra>,

        private dataSource: DataSource,
        private asientosContablesService: AsientosContablesService,
        private contabilizacionEngine: ContabilizacionEngine,
        private pagosService: PagosService,
        private readonly parametrizacionService: ParametrizacionContableService,
        private readonly inventarioService: InventarioService,
    ) { }

    async create(createFacturaCompraDto: CreateFacturaCompraDto, userId: string): Promise<FacturaCompra> {
        const fecha = DateUtil.normalizeDateOnly(createFacturaCompraDto.fecha, 'fecha');
        const fechaVencimiento = DateUtil.normalizeOptionalDateOnly(
            createFacturaCompraDto.fechaVencimiento,
            'fechaVencimiento',
        );
        const queryRunner = this.dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();

        try {
            const proveedor = await queryRunner.manager.findOne(Proveedor, {
                where: { id: createFacturaCompraDto.proveedorId }
            });

            if (!proveedor) {
                throw new NotFoundException('Proveedor no encontrado');
            }

            let subtotal = 0;
            let totalIva = 0;
            let descuento = 0;
            const detalles: Partial<FacturaCompraDetalle>[] = [];

            // Procesar items
            for (const itemDto of createFacturaCompraDto.items) {
                let articulo: Articulo | null = null;
                let cuentaContable: CuentaContable | null = null;

                if (itemDto.articuloId) {
                    articulo = await queryRunner.manager.findOne(Articulo, {
                        where: { id: itemDto.articuloId },
                        relations: ['categoriaArticulo', 'categoriaArticulo.cuentaPrincipal', 'impuestoRel']
                    });

                    if (!articulo) {
                        throw new NotFoundException(`Artículo ${itemDto.articuloId} no encontrado`);
                    }

                    if (!articulo.isActive) {
                        throw new BadRequestException(`El artículo ${articulo.nombre} no está activo`);
                    }

                    if (!articulo.categoriaArticulo?.cuentaPrincipal) {
                        throw new BadRequestException(`El artículo ${articulo.nombre} no tiene cuenta contable principal asignada en su categoría`);
                    }
                } else if (itemDto.cuentaContableId) {
                    cuentaContable = await queryRunner.manager.findOne(CuentaContable, {
                        where: { id: itemDto.cuentaContableId }
                    });

                    if (!cuentaContable) {
                        throw new NotFoundException(`Cuenta contable con ID ${itemDto.cuentaContableId} no encontrada`);
                    }
                } else {
                    throw new BadRequestException('Cada ítem debe tener un artículo o una cuenta contable');
                }

                if (fechaVencimiento) {
                    const fechaVencimientoDate = DateUtil.parseLocalSafely(fechaVencimiento);
                    if (fechaVencimientoDate < new Date()) {
                        throw new BadRequestException('La fecha de vencimiento no puede ser menor a la fecha actual');
                    }
                }

                if (createFacturaCompraDto.metodoPago) {
                    const metodoPago = await queryRunner.manager.findOne(MetodoPago, {
                        where: { codigo: createFacturaCompraDto.metodoPago }
                    });

                    if (!metodoPago) {
                        throw new NotFoundException('Método de pago no encontrado');
                    }

                    createFacturaCompraDto.metodoPago = metodoPago.codigo;
                }

                const quantity = Number(itemDto.quantity) || 0;
                if (quantity <= 0) {
                    const label = articulo ? articulo.nombre : (cuentaContable ? cuentaContable.nombre : 'concepto');
                    throw new BadRequestException(`La cantidad del ítem ${label} debe ser mayor a cero`);
                }
                const unitPrice = itemDto.unitPrice || (articulo ? articulo.precio : 0) || 0;
                if (unitPrice <= 0) {
                    const label = articulo ? articulo.nombre : (cuentaContable ? cuentaContable.nombre : 'concepto');
                    throw new BadRequestException(`El precio unitario del ítem ${label} debe ser mayor a cero`);
                }
                const totalSinDescuento = MathUtil.mul(itemDto.quantity, unitPrice);

                const descuentoPorcentaje = itemDto.discount || 0;
                const descuentoValor = MathUtil.percentage(totalSinDescuento, descuentoPorcentaje);

                const itemImporte = MathUtil.sub(totalSinDescuento, descuentoValor);

                const porcentajeIva = itemDto.iva || (articulo ? articulo.porcentajeIva : 0);
                let impuestoIdSeleccionado: string | undefined = undefined;
                if (itemDto.impuestoId) {
                    const impuesto = await queryRunner.manager.findOne(Impuesto, {
                        where: { id: itemDto.impuestoId, activo: true }
                    });
                    if (!impuesto) {
                        throw new NotFoundException(`Impuesto ${itemDto.impuestoId} no encontrado`);
                    }
                    impuestoIdSeleccionado = impuesto.id;
                } else {
                    impuestoIdSeleccionado = (articulo ? (articulo.impuestoId || undefined) : undefined);
                }

                const valorIva = MathUtil.percentage(itemImporte, porcentajeIva);

                const itemTotal = MathUtil.sum(itemImporte, valorIva);

                detalles.push({
                    articuloId: articulo ? articulo.id : null,
                    cuentaContableId: cuentaContable ? cuentaContable.id : null,
                    descripcion: itemDto.descripcion || (articulo ? articulo.nombre : (cuentaContable ? `${cuentaContable.codigo} - ${cuentaContable.nombre}` : '')),
                    unitPrice,
                    quantity: itemDto.quantity,
                    porcentajeIva,
                    impuestoId: impuestoIdSeleccionado,
                    valorIva,
                    valorSubtotal: totalSinDescuento,
                    descuento: itemDto.discount || 0,
                    valorDescuento: descuentoValor,
                    itemTotal
                });

                subtotal = MathUtil.sum(subtotal, totalSinDescuento);
                totalIva = MathUtil.sum(totalIva, valorIva);
                descuento = MathUtil.sum(descuento, descuentoValor);
            }

            const total = MathUtil.sum(MathUtil.sub(subtotal, descuento), totalIva);
            const isDraft = createFacturaCompraDto.isDraft;
            const numero = isDraft == true ? null : await this.generarNumeroGasto(queryRunner);

            // ⭐ Determinar estado de pago según si es borrador o no y considerando anticipos
            let paymentStatus: PaymentStatus;
            let saldoPendiente: number;
            let totalPagado: number;

            let montoAnticiposTotal = 0;
            if (createFacturaCompraDto.anticiposAsociados && createFacturaCompraDto.anticiposAsociados.length > 0) {
                montoAnticiposTotal = createFacturaCompraDto.anticiposAsociados.reduce(
                    (acc, curr) => MathUtil.sum(acc, curr.montoAplicado),
                    0,
                );
            }

            if (isDraft == true) {
                // Para BORRADORES: siempre PENDING con saldo = 0
                paymentStatus = PaymentStatus.PENDING;
                saldoPendiente = 0;
                totalPagado = 0;
            } else {
                // Para NO-BORRADORES: restamos el anticipo
                totalPagado = montoAnticiposTotal;
                saldoPendiente = MathUtil.sub(total, montoAnticiposTotal);
                paymentStatus = saldoPendiente === 0
                    ? PaymentStatus.PAID
                    : (totalPagado > 0 ? PaymentStatus.PARTIAL : PaymentStatus.PENDING);
            }

            // Crear gasto - Extraemos datos para evitar pasar el array de items del DTO directamente a la entidad
            const { items, ...dtoRest } = createFacturaCompraDto;

            const gasto = queryRunner.manager.create(FacturaCompra, {
                ...dtoRest,
                numero: numero || null,
                numeroFacturaProveedor: createFacturaCompraDto.numeroFacturaProveedor,
                fecha,
                proveedorId: proveedor.id,
                observaciones: createFacturaCompraDto.observaciones,
                formaPago: createFacturaCompraDto.formaPago,
                metodoPago: createFacturaCompraDto.metodoPago || null,
                cuentaBancariaId: createFacturaCompraDto.cuentaBancariaId || null,
                fechaVencimiento,
                subtotal,
                iva: totalIva,
                descuento,
                total,
                estado: isDraft == true ? GastoEstado.BORRADOR : GastoEstado.REGISTRADO,
                paymentStatus,
                saldoPendiente,
                totalPagado,
                createdById: userId,
            });

            const gastoGuardado = await queryRunner.manager.save(FacturaCompra, gasto);

            const itemsToSave = detalles.map(item =>
                queryRunner.manager.create(FacturaCompraDetalle, {
                    ...item,
                    facturaCompraId: gastoGuardado.id
                })
            );
            await queryRunner.manager.save(FacturaCompraDetalle, itemsToSave);


            // ⭐ Procesar aplicaciones de anticipos para compras
            if (createFacturaCompraDto.anticiposAsociados && createFacturaCompraDto.anticiposAsociados.length > 0) {
                for (const assoc of createFacturaCompraDto.anticiposAsociados) {
                    if (isDraft) {
                        // Borradores: guardar aplicación sin alterar saldos
                        const aplicacion = queryRunner.manager.create(AnticipoAplicacion, {
                            anticipoId: assoc.anticipoId,
                            facturaCompraId: gastoGuardado.id,
                            montoAplicado: assoc.montoAplicado,
                            fecha: DateUtil.parseLocalSafely(fecha),
                            estado: AplicacionEstado.BORRADOR,
                            creadoPorId: userId
                        });
                        await queryRunner.manager.save(AnticipoAplicacion, aplicacion);
                    } else {
                        // Emisión directa: validar, descontar saldo y guardar aplicación activa
                        const anticipo = await queryRunner.manager.findOne(Anticipo, {
                            where: { id: assoc.anticipoId },
                            lock: { mode: 'pessimistic_write' }
                        });
                        if (!anticipo) {
                            throw new NotFoundException(`Anticipo con ID ${assoc.anticipoId} no encontrado`);
                        }
                        if (anticipo.saldoDisponible < assoc.montoAplicado) {
                            throw new BadRequestException(`El anticipo ${anticipo.numero} ya no cuenta con saldo disponible suficiente. Saldo actual: $${anticipo.saldoDisponible}, requerido: $${assoc.montoAplicado}`);
                        }

                        anticipo.saldoDisponible = MathUtil.sub(anticipo.saldoDisponible, assoc.montoAplicado);
                        anticipo.estado = anticipo.saldoDisponible === 0 ? AnticipoEstado.APLICADO : AnticipoEstado.PARCIAL;
                        await queryRunner.manager.save(Anticipo, anticipo);

                        const aplicacion = queryRunner.manager.create(AnticipoAplicacion, {
                            anticipoId: assoc.anticipoId,
                            facturaCompraId: gastoGuardado.id,
                            montoAplicado: assoc.montoAplicado,
                            fecha: DateUtil.parseLocalSafely(fecha),
                            estado: AplicacionEstado.ACTIVO,
                            creadoPorId: userId
                        });
                        await queryRunner.manager.save(AnticipoAplicacion, aplicacion);
                    }
                }
            }


            // ⭐ GENERAR ASIENTO CONTABLE AUTOMÁTICO (Factura + Cruces de Anticipo)
            if (!isDraft) {
                try {
                    gastoGuardado.items = itemsToSave;
                    gastoGuardado.proveedor = proveedor;
                    if (gastoGuardado.cuentaBancariaId) {
                        const gastoConRelacion = await queryRunner.manager.findOne(FacturaCompra, {
                            where: { id: gastoGuardado.id },
                            relations: ['cuentaBancaria'],
                        });
                        if (gastoConRelacion) {
                            gastoGuardado.cuentaBancaria = gastoConRelacion.cuentaBancaria;
                        }
                    }
                    // 1. Contabilizar factura al 100%
                    await this.contabilizacionEngine.contabilizarDocumento('FACTURA_COMPRA', gastoGuardado.id, userId, queryRunner);
                    this.logger.log(`Asiento contable generado para gasto ${gastoGuardado.numero}`);

                    // 2. Generar asientos de cruce para cada anticipo asociado (compras)
                    const aplicacionesActivas = await queryRunner.manager.find(AnticipoAplicacion, {
                        where: { facturaCompraId: gastoGuardado.id, estado: AplicacionEstado.ACTIVO },
                        relations: ['anticipo'],
                    });

                    if (aplicacionesActivas.length > 0) {
                        const proveedorConCuenta = await queryRunner.manager.findOne(Proveedor, {
                            where: { id: gastoGuardado.proveedorId },
                            relations: ['cuentaContable'],
                        });

                        const config = await this.parametrizacionService.getConfiguracion();
                        let cuentaTerceroDefaultId = config?.cuentaPagarProveedoresId;
                        let defaultCodigo = '2205';

                        if (itemsToSave && itemsToSave.length > 0) {
                            const articulos = await queryRunner.manager.find(Articulo, {
                                where: { id: In(itemsToSave.map(i => i.articuloId)) },
                                relations: ['categoriaArticulo', 'categoriaArticulo.cuentaPrincipal'],
                            });
                            if (articulos.some(a => a.categoriaArticulo?.cuentaPrincipal?.codigo?.startsWith('5'))) {
                                cuentaTerceroDefaultId = config?.cuentaPagarGastosId;
                                defaultCodigo = '2335';
                            }
                        }

                        if (!cuentaTerceroDefaultId) {
                            cuentaTerceroDefaultId = (await this.asientosContablesService.obtenerCuentaPorCodigo(defaultCodigo)).id;
                        }

                        const cuentaTerceroId = proveedorConCuenta?.cuentaContable?.id ||
                            proveedorConCuenta?.cuentaContableId ||
                            cuentaTerceroDefaultId;

                        for (const app of aplicacionesActivas) {
                            const anticipo = app.anticipo;
                            const cuentaAnticipoId = anticipo.cuentaContableId ||
                                (await this.asientosContablesService.obtenerCuentaPorCodigo('133005')).id;

                            const asientoCruce = await this.asientosContablesService.generarAsientoCruceAnticipo(
                                {
                                    tipo: 'compra',
                                    cuentaTerceroId,
                                    cuentaAnticipoId,
                                    monto: app.montoAplicado,
                                    fecha: this.toDate(gastoGuardado.fecha),
                                    referencia: gastoGuardado.numero || '',
                                    descripcion: `Cruce automático de anticipo ${anticipo.numero} en Compra ${gastoGuardado.numero || ''}`,
                                    terceroId: gastoGuardado.proveedorId,
                                    userId,
                                },
                                queryRunner,
                            );

                            app.asientoId = asientoCruce.id;
                            await queryRunner.manager.save(AnticipoAplicacion, app);
                            this.logger.log(`Asiento de cruce de anticipo (${anticipo.numero}) generado para compra ${gastoGuardado.numero}`);
                        }
                    }
                } catch (asientoError) {
                    await queryRunner.manager.update(
                        FacturaCompra,
                        { id: gastoGuardado.id },
                        {
                            estado: GastoEstado.ERROR_ASIENTO,
                            asientoError: asientoError.message,
                            fechaAsientoError: new Date()
                        }
                    );

                    this.logger.error(`Error generando asiento para gasto ${gastoGuardado.numero}: ${asientoError.message}`);
                }

                // Pago automático si es contado (dentro de la misma transacción)
                if (createFacturaCompraDto.formaPago === FormaPago.CONTADO) {
                    const pagoMonto = MathUtil.sub(total, montoAnticiposTotal);
                    if (pagoMonto > 0) {
                        const medioPago = createFacturaCompraDto.metodoPago === '47' || createFacturaCompraDto.metodoPago === '42'
                            ? MedioPago.BANCO
                            : MedioPago.CAJA;

                        await this.pagosService.registrarPago(
                            gastoGuardado.id,
                            {
                                monto: pagoMonto,
                                fecha: `${fecha}T12:00:00.000Z`,
                                medioPago,
                                cuentaBancariaId: createFacturaCompraDto.cuentaBancariaId || undefined,
                                referencia: `Pago automático contado - Compra ${gastoGuardado.numero}`,
                                notas: 'Pago generado de forma automática al registrar compra de contado.',
                            },
                            userId,
                            queryRunner,
                        );
                    }
                }
            }

            await queryRunner.commitTransaction();
            this.logger.log(`Gasto creado: ${gastoGuardado.numero}`);

            // Kardex best-effort (post-commit, fuera del rollback contable):
            // la compra creada directa en REGISTRADO también suma stock
            // (el paso por registrar() solo aplica a las nacidas en BORRADOR).
            if (!isDraft) {
                try {
                    const kardex: ResultadoKardex = await this.inventarioService.registrarEntradasCompra(
                        this.dataSource.manager,
                        gastoGuardado.id,
                        (detalles ?? []).map((d) => ({
                            articuloId: d.articuloId,
                            cantidad: Number(d.quantity),
                        })),
                        gastoGuardado.numero || '',
                        userId,
                    );
                    const alertas = InventarioService.alertasNegativo(kardex);
                    if (alertas.length) {
                        (gastoGuardado as any).advertenciasInventario = alertas;
                    }
                } catch (invError) {
                    this.logger.error(`Error kardex compra directa ${gastoGuardado.numero}: ${invError.message}`);
                }
            }
            return gastoGuardado;

        } catch (error) {
            await queryRunner.rollbackTransaction();
            this.logger.error(`Error creando gasto: ${error.message}`, error.stack);

            if (error instanceof NotFoundException || error instanceof BadRequestException) {
                throw error;
            }

            throw new InternalServerErrorException('Error al crear el gasto');
        } finally {
            await queryRunner.release();
        }
    }

    async findAll(options: ComprasFilterDto): Promise<{ data: FacturaCompra[], meta: any }> {
        try {
            const { page = 1, limit = 10, ...where } = options;
            const safeLimit = [10, 25, 50, 100].includes(Number(limit)) ? Number(limit) : 10;
            const safePage = Math.max(1, Number(page) || 1);
            const skip = (safePage - 1) * safeLimit;

            const queryBuilder = this.facturaCompraRepository
                .createQueryBuilder('invoice')
                .leftJoinAndSelect('invoice.proveedor', 'proveedor')
                .leftJoinAndSelect('invoice.items', 'items')
                .leftJoinAndSelect('items.articulo', 'articulo')
                .leftJoinAndSelect('invoice.createdBy', 'createdBy')
                .leftJoinAndSelect('invoice.cuentaBancaria', 'cuentaBancaria')
                .where('1=1');

            // Aplicar filtros
            if (where.estado) {
                queryBuilder.andWhere('invoice.estado = :estado', { estado: where.estado });
            }

            if (where.paymentStatus) {
                queryBuilder.andWhere('invoice.paymentStatus = :paymentStatus', { paymentStatus: where.paymentStatus });
            }

            if (where.providerName?.trim()) {
                const providerName = `%${where.providerName.trim()}%`;
                queryBuilder.andWhere(new Brackets((providerQuery) => {
                    providerQuery
                        .where("COALESCE(proveedor.razonSocial, '') ILIKE :providerName", { providerName })
                        .orWhere("CONCAT_WS(' ', proveedor.nombre, proveedor.apellido) ILIKE :providerName", { providerName })
                        .orWhere("COALESCE(proveedor.identificacion, '') ILIKE :providerName", { providerName });
                }));
            }

            if (where.numeroFactura?.trim()) {
                queryBuilder.andWhere('invoice.numero ILIKE :numeroFactura', {
                    numeroFactura: `%${where.numeroFactura.trim()}%`,
                });
            }

            if (where.numeroFacturaProveedor?.trim()) {
                queryBuilder.andWhere('invoice.numeroFacturaProveedor ILIKE :numeroFacturaProveedor', {
                    numeroFacturaProveedor: `%${where.numeroFacturaProveedor.trim()}%`,
                });
            }

            if (where.search?.trim()) {
                const search = `%${where.search.trim()}%`;
                queryBuilder.andWhere(new Brackets((searchQuery) => {
                    searchQuery
                        .where("COALESCE(invoice.numero, '') ILIKE :search", { search })
                        .orWhere("COALESCE(invoice.numeroFacturaProveedor, '') ILIKE :search", { search })
                        .orWhere("COALESCE(proveedor.razonSocial, '') ILIKE :search", { search })
                        .orWhere("CONCAT_WS(' ', proveedor.nombre, proveedor.apellido) ILIKE :search", { search })
                        .orWhere("COALESCE(proveedor.identificacion, '') ILIKE :search", { search });
                }));
            }

            if (where.startDate && where.endDate) {
                queryBuilder.andWhere('invoice.createdAt BETWEEN :startDate AND :endDate', {
                    startDate: where.startDate,
                    endDate: where.endDate,
                });
            }

            // Ordenar y paginar
            queryBuilder
                .orderBy('invoice.createdAt', 'DESC')
                .skip(skip)
                .take(safeLimit);

            const [data, total] = await queryBuilder.getManyAndCount();

            await this.anexarResumenNotas(data);

            const meta = {
                page: safePage,
                limit: safeLimit,
                total,
                totalPages: Math.ceil(total / safeLimit),
            };

            return { data, meta };

        } catch (error) {
            this.logger.error(`Error obteniendo facturas de compra: ${error.message}`, error.stack);
            throw new InternalServerErrorException('Error al obtener las facturas de compra');
        }
    }

    /**
     * Resumen de notas crédito/débito aplicadas a una factura de compra (Fase 1: solo lectura).
     * "Afecta saldo": estado registrado o error_asiento (mismo criterio que
     * calcularTotalNotasCredito en notas-ajuste-compras). Borradores y anuladas
     * se reportan como informativas.
     */
    async getNotasResumen(facturaId: string) {
        const factura = await this.facturaCompraRepository.findOne({ where: { id: facturaId } });
        if (!factura) {
            throw new NotFoundException(`Factura de compra ${facturaId} no encontrada`);
        }

        const notas = await this.notaAjusteCompraRepository.find({
            where: { facturaOriginalId: facturaId },
            order: { fecha: 'DESC', createdAt: 'DESC' },
        });

        const afecta = (estado: EstadoNotaCompra) =>
            estado === EstadoNotaCompra.REGISTERED || estado === EstadoNotaCompra.ERROR_ASIENTO;

        let totalNCAplicado = 0;
        let totalNDAplicado = 0;
        let countNC = 0;
        let countND = 0;
        let countBorrador = 0;

        const items = notas.map((n) => {
            const afectaSaldo = afecta(n.estado);
            // Aplicación exacta si la nota la registró (espejo ventas); legacy: su total.
            const aplicado = afectaSaldo
                ? (n.saldoAplicado ? Number(n.valorAplicadoCartera ?? 0) : Number(n.total))
                : 0;
            if (n.tipo === TipoNotaCompra.CREDITO) {
                countNC++;
                if (afectaSaldo) totalNCAplicado += aplicado;
            } else {
                countND++;
                if (afectaSaldo) totalNDAplicado += aplicado;
            }
            if (n.estado === EstadoNotaCompra.DRAFT) countBorrador++;
            return {
                id: n.id,
                tipo: n.tipo,
                numeroCompleto: n.numeroCompleto,
                fecha: n.fecha,
                motivo: n.motivo,
                total: Number(n.total),
                estado: n.estado,
                afectaSaldo,
                valorAplicado: Math.round(aplicado * 100) / 100,
                esReembolsoAbono: n.esReembolsoAbono ?? false,
            };
        });

        const total = Number(factura.total);
        const round2 = (v: number) => Math.round(v * 100) / 100;
        return {
            facturaId,
            totalFactura: total,
            totalNCAplicado: round2(totalNCAplicado),
            totalNDAplicado: round2(totalNDAplicado),
            netoExigible: round2(total - totalNCAplicado + totalNDAplicado),
            tieneNota: notas.length > 0,
            countNC,
            countND,
            countBorrador,
            items,
        };
    }

    private async anexarResumenNotas(facturas: FacturaCompra[]): Promise<void> {
        if (!facturas || facturas.length === 0) return;
        const ids = facturas.map((f) => f.id);
        const rows: Array<{ facturaId: string; total: string; aplicadas: string; aplicadasND: string; countNC: string; countND: string }> =
            await this.notaAjusteCompraRepository
                .createQueryBuilder('nota')
                .select('nota.facturaOriginalId', 'facturaId')
                .addSelect('COUNT(*)', 'total')
                .addSelect(
                    `SUM(CASE WHEN nota.tipo = '${TipoNotaCompra.CREDITO}' AND nota.estado IN ('${EstadoNotaCompra.REGISTERED}', '${EstadoNotaCompra.ERROR_ASIENTO}') THEN COALESCE(CASE WHEN nota."saldoAplicado" THEN nota."valorAplicadoCartera" ELSE nota.total END, 0) ELSE 0 END)`,
                    'aplicadas',
                )
                .addSelect(
                    `SUM(CASE WHEN nota.tipo = '${TipoNotaCompra.DEBITO}' AND nota.estado IN ('${EstadoNotaCompra.REGISTERED}', '${EstadoNotaCompra.ERROR_ASIENTO}') THEN COALESCE(CASE WHEN nota."saldoAplicado" THEN nota."valorAplicadoCartera" ELSE nota.total END, 0) ELSE 0 END)`,
                    'aplicadasND',
                )
                .addSelect(`SUM(CASE WHEN nota.tipo = '${TipoNotaCompra.CREDITO}' THEN 1 ELSE 0 END)`, 'countNC')
                .addSelect(`SUM(CASE WHEN nota.tipo = '${TipoNotaCompra.DEBITO}' THEN 1 ELSE 0 END)`, 'countND')
                .where('nota.facturaOriginalId IN (:...ids)', { ids })
                .groupBy('nota.facturaOriginalId')
                .getRawMany();

        const map = new Map(rows.map((r) => [r.facturaId, r]));
        for (const f of facturas) {
            const r = map.get(f.id);
            (f as any).notasResumen = r
                ? {
                    tieneNota: true,
                    totalNCAplicado: Number(r.aplicadas ?? 0),
                    totalNDAplicado: Number(r.aplicadasND ?? 0),
                    countNC: Number(r.countNC ?? 0),
                    countND: Number(r.countND ?? 0),
                }
                : { tieneNota: false, totalNCAplicado: 0, totalNDAplicado: 0, countNC: 0, countND: 0 };
        }
    }

    async findOne(id: string): Promise<FacturaCompra> {
        try {
            const factura = await this.facturaCompraRepository.findOne({
                where: { id },
                relations: ['proveedor', 'items', 'items.articulo', 'items.impuestoRel', 'metodoPagoRel', 'createdBy', 'cuentaBancaria']
            });

            if (!factura) {
                throw new NotFoundException(`Factura de compra ${id} no encontrada`);
            }

            return factura;

        } catch (error) {
            if (error instanceof NotFoundException) {
                throw error;
            }
            this.logger.error(`Error obteniendo factura de compra: ${error.message}`, error.stack);
            throw new InternalServerErrorException('Error al obtener la factura de compra');
        }
    }

    async registrar(id: string, userId: string): Promise<FacturaCompra> {
        const queryRunner = this.dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();

        try {
            const factura = await queryRunner.manager.findOne(FacturaCompra, {
                where: { id },
                relations: ['items', 'items.articulo', 'proveedor']
            });

            if (!factura) {
                throw new NotFoundException(`Factura de compra ${id} no encontrada`);
            }

            if (factura.estado !== GastoEstado.BORRADOR) {
                throw new BadRequestException('Solo se pueden registrar facturas en estado borrador');
            }


            const numero = await this.generarNumeroGasto(queryRunner);
            // 1. Obtener y procesar los anticipos en borrador
            const aplicacionesBorrador = await queryRunner.manager.find(AnticipoAplicacion, {
                where: { facturaCompraId: id, estado: AplicacionEstado.BORRADOR },
            });

            let montoAnticiposTotal = 0;
            for (const app of aplicacionesBorrador) {
                const anticipo = await queryRunner.manager.findOne(Anticipo, {
                    where: { id: app.anticipoId },
                    lock: { mode: 'pessimistic_write' },
                });
                if (!anticipo) {
                    throw new NotFoundException(`Anticipo con ID ${app.anticipoId} no encontrado`);
                }
                if (anticipo.saldoDisponible < app.montoAplicado) {
                    throw new BadRequestException(`El anticipo ${anticipo.numero} ya no cuenta con saldo disponible suficiente.`);
                }

                anticipo.saldoDisponible = MathUtil.sub(anticipo.saldoDisponible, app.montoAplicado);
                anticipo.estado = anticipo.saldoDisponible === 0 ? AnticipoEstado.APLICADO : AnticipoEstado.PARCIAL;
                await queryRunner.manager.save(Anticipo, anticipo);

                app.estado = AplicacionEstado.ACTIVO;
                await queryRunner.manager.save(AnticipoAplicacion, app);

                montoAnticiposTotal = MathUtil.sum(montoAnticiposTotal, app.montoAplicado);
            }

            const totalPagado = montoAnticiposTotal;
            const saldoPendiente = MathUtil.sub(factura.total, totalPagado);
            const paymentStatus = saldoPendiente === 0
                ? PaymentStatus.PAID
                : (totalPagado > 0 ? PaymentStatus.PARTIAL : PaymentStatus.PENDING);

            // ✅ FIX: update() selectivo — no toca campos financieros (subtotal, iva, descuento, total)
            await queryRunner.manager.update(
                FacturaCompra,
                { id },
                {
                    numero,
                    estado: GastoEstado.REGISTRADO,
                    paymentStatus,
                    saldoPendiente,
                    totalPagado
                },
            );

            // Re-fetch con datos frescos desde BD para el asiento contable
            const facturaActualizada = await queryRunner.manager.findOne(FacturaCompra, {
                where: { id },
                relations: ['items', 'items.articulo', 'proveedor']
            });


            // ── Contabilización + cruces + pago automático, TODO en la misma transacción.
            // Cualquier fallo revierte TODO (rollback total): sin asiento, sin pago,
            // factura de vuelta a BORRADOR y sin número asignado.
            {
                // 1. Contabilizar factura al 100%
                await this.contabilizacionEngine.contabilizarDocumento('FACTURA_COMPRA', facturaActualizada!.id, userId, queryRunner);

                // 2. Generar asientos de cruce para cada anticipo asociado (compras)
                const aplicacionesActivas = await queryRunner.manager.find(AnticipoAplicacion, {
                    where: { facturaCompraId: facturaActualizada!.id, estado: AplicacionEstado.ACTIVO },
                    relations: ['anticipo'],
                });

                if (aplicacionesActivas.length > 0) {
                    const proveedorConCuenta = await queryRunner.manager.findOne(Proveedor, {
                        where: { id: facturaActualizada!.proveedorId },
                        relations: ['cuentaContable'],
                    });

                    const config = await this.parametrizacionService.getConfiguracion();
                    let cuentaTerceroDefaultId = config?.cuentaPagarProveedoresId;
                    let defaultCodigo = '2205';

                    if (facturaActualizada!.items && facturaActualizada!.items.length > 0) {
                        const articulos = await queryRunner.manager.find(Articulo, {
                            where: { id: In(facturaActualizada!.items.map(i => i.articuloId)) },
                            relations: ['categoriaArticulo', 'categoriaArticulo.cuentaPrincipal'],
                        });
                        if (articulos.some(a => a.categoriaArticulo?.cuentaPrincipal?.codigo?.startsWith('5'))) {
                            cuentaTerceroDefaultId = config?.cuentaPagarGastosId;
                            defaultCodigo = '2335';
                        }
                    }

                    if (!cuentaTerceroDefaultId) {
                        cuentaTerceroDefaultId = (await this.asientosContablesService.obtenerCuentaPorCodigo(defaultCodigo)).id;
                    }

                    const cuentaTerceroId = proveedorConCuenta?.cuentaContable?.id ||
                        proveedorConCuenta?.cuentaContableId ||
                        cuentaTerceroDefaultId;

                    for (const app of aplicacionesActivas) {
                        const anticipo = app.anticipo;
                        const cuentaAnticipoId = anticipo.cuentaContableId ||
                            (await this.asientosContablesService.obtenerCuentaPorCodigo('133005')).id;

                        const asientoCruce = await this.asientosContablesService.generarAsientoCruceAnticipo(
                            {
                                tipo: 'compra',
                                cuentaTerceroId,
                                cuentaAnticipoId,
                                monto: app.montoAplicado,
                                fecha: this.toDate(facturaActualizada!.fecha),
                                referencia: facturaActualizada!.numero || '',
                                descripcion: `Cruce automático de anticipo ${anticipo.numero} en Compra ${facturaActualizada!.numero || ''}`,
                                terceroId: facturaActualizada!.proveedorId,
                                userId,
                            },
                            queryRunner,
                        );

                        app.asientoId = asientoCruce.id;
                        await queryRunner.manager.save(AnticipoAplicacion, app);
                        this.logger.log(`Asiento de cruce de anticipo (${anticipo.numero}) generado para compra ${facturaActualizada!.numero}`);
                    }
                }
            }

            // Pago automático si es de contado (dentro de la misma transacción)
            if (factura.formaPago === FormaPago.CONTADO) {
                const pagoMonto = MathUtil.sub(Number(factura.total), montoAnticiposTotal);
                if (pagoMonto > 0) {
                    const medioPago = factura.metodoPago === '47' || factura.metodoPago === '42'
                        ? MedioPago.BANCO
                        : MedioPago.CAJA;

                    await this.pagosService.registrarPago(
                        factura.id,
                        {
                            monto: pagoMonto,
                            fecha: this.toISOString(factura.fecha),
                            medioPago,
                            cuentaBancariaId: factura.cuentaBancariaId || undefined,
                            referencia: `Pago automático contado - Compra ${numero}`,
                            notas: 'Pago generado de forma automática al registrar compra de contado.',
                        },
                        userId,
                        queryRunner,
                    );
                }
            }

            await queryRunner.commitTransaction();
            this.logger.log(`Factura de compra ${numero} registrada correctamente (asiento + pago)`);

            // Kardex best-effort (post-commit, fuera del rollback contable):
            // la compra registrada suma stock. Nunca bloquea el registro.
            let advertenciasRegistro: AdvertenciaInventario[] = [];
            try {
                const kardex: ResultadoKardex = await this.inventarioService.registrarEntradasCompra(
                    this.dataSource.manager,
                    id,
                    (facturaActualizada!.items ?? []).map((it) => ({
                        articuloId: it.articuloId,
                        cantidad: Number(it.quantity),
                    })),
                    numero,
                    userId,
                );
                advertenciasRegistro = InventarioService.alertasNegativo(kardex);
            } catch (invError) {
                this.logger.error(`Error kardex compra ${numero}: ${invError.message}`);
            }

            const registrada = await this.findOne(id);
            if (advertenciasRegistro.length) {
                (registrada as any).advertenciasInventario = advertenciasRegistro;
            }
            return registrada;

        } catch (error) {
            // Rollback total: sin asiento, sin pago, factura de vuelta a BORRADOR.
            await queryRunner.rollbackTransaction();
            this.logger.error(`Error registrando factura ${id}: ${error.message}`, error.stack);
            throw error;
        } finally {
            await queryRunner.release();
        }
    }

    /**
     * Normaliza fechas que pueden llegar como `string` (columnas `date` de
     * Postgres) o como `Date`. Evita `X.toISOString is not a function`.
     */
    private toDate(value: Date | string | null | undefined, fallback: Date = new Date()): Date {
        if (!value) return fallback;
        const date = value instanceof Date ? value : new Date(value);
        return Number.isNaN(date.getTime()) ? fallback : date;
    }

    private toISOString(value: Date | string | null | undefined): string {
        return this.toDate(value).toISOString();
    }

    private async generarNumeroGasto(queryRunner: any): Promise<string> {
        const numero = await nextSequentialNumber(queryRunner.manager, 'factura-compra:FC');
        return `FC-${numero.padStart(6, '0')}`;
    }

    async anular(id: string, userId: string): Promise<FacturaCompra> {
        const factura = await this.findOne(id);

        if (factura.estado === GastoEstado.ANULADO) {
            throw new BadRequestException('La factura de compra ya está anulada');
        }

        // ✅ Validar: no anular si tiene pagos parciales registrados
        if (factura.paymentStatus === PaymentStatus.PARTIAL || factura.paymentStatus === PaymentStatus.PAID) {
            throw new BadRequestException(
                'No se puede anular una factura de compra pagada o con pagos registrados.'
            );
        }

        const queryRunner = this.dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();

        try {
            // 1. Revertir aplicaciones de anticipos
            const aplicaciones = await queryRunner.manager.find(AnticipoAplicacion, {
                where: { facturaCompraId: id, estado: AplicacionEstado.ACTIVO }
            });

            for (const app of aplicaciones) {
                const anticipo = await queryRunner.manager.findOne(Anticipo, {
                    where: { id: app.anticipoId },
                    lock: { mode: 'pessimistic_write' }
                });
                if (anticipo) {
                    const nuevoSaldo = MathUtil.sum(anticipo.saldoDisponible, app.montoAplicado);
                    const nuevoEstado = nuevoSaldo === anticipo.montoOriginal ? AnticipoEstado.PENDIENTE : AnticipoEstado.PARCIAL;

                    await queryRunner.manager.update(Anticipo, { id: anticipo.id }, {
                        saldoDisponible: nuevoSaldo,
                        estado: nuevoEstado
                    });
                }
                await queryRunner.manager.update(AnticipoAplicacion, { id: app.id }, {
                    estado: AplicacionEstado.REVERTIDO
                });
            }

            // Revertir también las de borrador por si acaso
            await queryRunner.manager.update(
                AnticipoAplicacion,
                { facturaCompraId: id, estado: AplicacionEstado.BORRADOR },
                { estado: AplicacionEstado.REVERTIDO }
            );

            // 2. Anular la factura
            await queryRunner.manager.update(
                FacturaCompra,
                { id },
                { estado: GastoEstado.ANULADO, paymentStatus: PaymentStatus.CANCELLED, asientoError: null },
            );

            await queryRunner.commitTransaction();

            const facturaAnulada = await this.findOne(id);

            // ✅ Generar asiento de anulación y de reversión de cruces de anticipo
            try {
                await this.asientosContablesService.generarAsientoAnulacionFacturaCompra(facturaAnulada, userId);
                this.logger.log(`Asiento de anulación generado para compra ${facturaAnulada.numero}`);

                // Anular los asientos contables de cruce asociados (compras)
                if (aplicaciones.length > 0) {
                    const qrAnulacionCruce = this.dataSource.createQueryRunner();
                    await qrAnulacionCruce.connect();
                    await qrAnulacionCruce.startTransaction();
                    try {
                        for (const app of aplicaciones) {
                            if (app.asientoId) {
                                await this.asientosContablesService.anularAsiento(
                                    app.asientoId,
                                    TipoAsiento.ANULACION_COMPROBANTE,
                                    userId,
                                    qrAnulacionCruce,
                                );
                                this.logger.log(`Asiento de cruce de anticipo (${app.asientoId}) anulado para compra ${facturaAnulada.numero}`);
                            }
                        }
                        await qrAnulacionCruce.commitTransaction();
                    } catch (cruceAnulacionError) {
                        await qrAnulacionCruce.rollbackTransaction();
                        this.logger.error(`Error anulando asientos de cruce para compra: ${cruceAnulacionError.message}`);
                        throw cruceAnulacionError;
                    } finally {
                        await qrAnulacionCruce.release();
                    }
                }
            } catch (asientoError) {
                await this.facturaCompraRepository.update(
                    { id },
                    {
                        estado: GastoEstado.ERROR_ASIENTO,
                        asientoError: asientoError.message,
                        fechaAsientoError: new Date(),
                    },
                );
                this.logger.error(`Error generando asientos de anulación para compra ${facturaAnulada.numero}: ${asientoError.message}`);
            }

            // Kardex best-effort: la compra anulada revierte sus ENTRADAs.
            let advertenciasAnulacion: AdvertenciaInventario[] = [];
            try {
                const kardex: ResultadoKardex = await this.inventarioService.revertirDocumento(
                    this.dataSource.manager,
                    DocumentoInventario.FACTURA_COMPRA,
                    id,
                    `Anulación compra ${facturaAnulada.numero}`,
                    userId,
                );
                advertenciasAnulacion = InventarioService.alertasNegativo(kardex);
            } catch (invError) {
                this.logger.error(`Error kardex anulación compra ${facturaAnulada.numero}: ${invError.message}`);
            }

            const anulada = await this.findOne(id);
            if (advertenciasAnulacion.length) {
                (anulada as any).advertenciasInventario = advertenciasAnulacion;
            }
            return anulada;
        } catch (error) {
            await queryRunner.rollbackTransaction();
            this.logger.error(`Error anulando factura de compra ${id}: ${error.message}`, error.stack);
            throw new InternalServerErrorException('Error al anular factura de compra');
        } finally {
            await queryRunner.release();
        }
    }

    async update(id: string, updateFacturaCompraDto: UpdateFacturaCompraDto): Promise<FacturaCompra> {
        const fecha = updateFacturaCompraDto.fecha
            ? DateUtil.normalizeDateOnly(updateFacturaCompraDto.fecha, 'fecha')
            : undefined;
        const fechaVencimiento = updateFacturaCompraDto.fechaVencimiento !== undefined
            ? DateUtil.normalizeOptionalDateOnly(updateFacturaCompraDto.fechaVencimiento, 'fechaVencimiento')
            : undefined;
        if (updateFacturaCompraDto.items && updateFacturaCompraDto.items.length === 0) {
            throw new BadRequestException('La factura debe tener al menos un item');
        }

        if (fechaVencimiento) {
            const fechaVencimientoDate = DateUtil.parseLocalSafely(fechaVencimiento);
            if (fechaVencimientoDate < new Date()) {
                throw new BadRequestException('La fecha de vencimiento no puede ser menor a la fecha actual');
            }
        }

        const queryRunner = this.dataSource.createQueryRunner();

        await queryRunner.connect();
        await queryRunner.startTransaction();

        try {
            const factura = await queryRunner.manager.findOne(FacturaCompra, {
                where: { id },
                relations: ['items', 'items.articulo']
            });

            if (!factura) {
                throw new NotFoundException(`Factura de compra ${id} no encontrada`);
            }

            if (!factura.puedeEditarse()) {
                throw new BadRequestException('La factura de compra no se puede editar');
            }

            let subtotal = 0;
            let totalIva = 0;
            let descuento = 0;
            let total = 0;

            if (updateFacturaCompraDto.items && updateFacturaCompraDto.items.length > 0) {
                const calc = await this.calcularTotales(queryRunner, updateFacturaCompraDto.items);

                subtotal = calc.subtotal;
                totalIva = calc.totalIva;
                descuento = calc.descuento;
                total = MathUtil.sum(MathUtil.sub(subtotal, descuento), totalIva);

                // eliminar items actuales
                await queryRunner.manager.delete(FacturaCompraDetalle, { facturaCompraId: id });

                // guardar items
                const itemsToSave = calc.detalles.map(item =>
                    queryRunner.manager.create(FacturaCompraDetalle, {
                        ...item,
                        facturaCompraId: factura.id
                    })
                );

                await queryRunner.manager.save(FacturaCompraDetalle, itemsToSave);
            }

            const updatePayload: any = {
                proveedorId: updateFacturaCompraDto.proveedorId,
                fecha,
                formaPago: updateFacturaCompraDto.formaPago,
                metodoPago: updateFacturaCompraDto.metodoPago || null,
                cuentaBancariaId: updateFacturaCompraDto.cuentaBancariaId || null,
                fechaVencimiento: fechaVencimiento ?? null,
                observaciones: updateFacturaCompraDto.observaciones,
                subtotal,
                iva: totalIva,
                descuento,
                total
            };

            // ⭐ Si la factura sigue siendo BORRADOR, resetear estados de pago
            if (factura.estado === GastoEstado.BORRADOR) {
                updatePayload.paymentStatus = PaymentStatus.PENDING;
                updatePayload.saldoPendiente = 0;
                updatePayload.totalPagado = 0;

                // Limpiar y recrear las aplicaciones de anticipo en borrador
                if (updateFacturaCompraDto.anticiposAsociados) {
                    await queryRunner.manager.delete(AnticipoAplicacion, { facturaCompraId: id });
                    for (const assoc of updateFacturaCompraDto.anticiposAsociados) {
                        const aplicacion = queryRunner.manager.create(AnticipoAplicacion, {
                            anticipoId: assoc.anticipoId,
                            facturaCompraId: id,
                            montoAplicado: assoc.montoAplicado,
                            fecha: fecha
                                ? DateUtil.parseLocalSafely(fecha)
                                : factura.fecha,
                            estado: AplicacionEstado.BORRADOR,
                            creadoPorId: factura.createdById
                        });
                        await queryRunner.manager.save(AnticipoAplicacion, aplicacion);
                    }
                }
            }

            this.logger.debug(`Actualizando factura ${id} con payload: ${JSON.stringify(updatePayload)}`);

            // update directo (más rápido que save)
            await queryRunner.manager.update(
                FacturaCompra,
                { id },
                updatePayload
            );

            await queryRunner.commitTransaction();
            this.logger.log(`Factura ${id} actualizada exitosamente`);

            return await this.findOne(id);

        } catch (error) {
            await queryRunner.rollbackTransaction();
            this.logger.error(`Error actualizando factura ${id}: ${error.message}`, error.stack);
            throw new InternalServerErrorException('Error al actualizar la factura');
        } finally {
            await queryRunner.release();
        }
    }

    async remove(id: string) {
        const queryRunner = this.dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();

        try {
            const factura = await queryRunner.manager.findOne(FacturaCompra, {
                where: { id },
                relations: ['items']
            });

            if (!factura) {
                throw new NotFoundException('Factura no encontrada');
            }

            if (!factura.puedeEliminarse()) {
                throw new BadRequestException('Solo se pueden eliminar facturas en estado borrador');
            }

            // Verificar si tiene pagos
            const pagos = await queryRunner.manager.find(Pago, {
                where: { facturaCompraId: id }
            });

            if (pagos.length > 0) {
                throw new BadRequestException('No se puede eliminar la factura porque tiene pagos asociados');
            }

            await queryRunner.manager.softRemove(factura);
            await queryRunner.manager.softRemove(factura.items);


            await queryRunner.commitTransaction();
            this.logger.log(`Factura ${id} eliminada exitosamente`);

        } catch (error) {
            await queryRunner.rollbackTransaction();
            this.logger.error(`Error eliminando factura ${id}: ${error.message}`, error.stack);
            throw error;
        } finally {
            await queryRunner.release();
        }
    }

    private async calcularTotales(queryRunner: QueryRunner, items: CreateFacturaCompraItemDto[]):
        Promise<{ subtotal: number; totalIva: number; descuento: number, detalles: Partial<FacturaCompraDetalle>[] }> {

        let subtotal = 0;
        let totalIva = 0;
        let descuento = 0;
        const detalles: Partial<FacturaCompraDetalle>[] = [];

        for (const item of items) {
            let articulo: Articulo | null = null;
            let cuentaContable: CuentaContable | null = null;

            if (item.articuloId) {
                articulo = await queryRunner.manager.findOne(Articulo, {
                    where: { id: item.articuloId },
                    relations: ['categoriaArticulo', 'categoriaArticulo.cuentaPrincipal', 'impuestoRel']
                });

                if (!articulo) throw new NotFoundException(`Producto no encontrado: ${item.articuloId}`);
                if (!articulo.isActive) throw new BadRequestException(`El producto ${articulo.nombre} no está activo`);
            } else if (item.cuentaContableId) {
                cuentaContable = await queryRunner.manager.findOne(CuentaContable, {
                    where: { id: item.cuentaContableId }
                });

                if (!cuentaContable) throw new NotFoundException(`Cuenta contable con ID ${item.cuentaContableId} no encontrada`);
                if (!cuentaContable.isActive) throw new BadRequestException(`La cuenta contable ${cuentaContable.nombre} no está activa`);
            } else {
                throw new BadRequestException('Cada ítem debe tener un artículo o una cuenta contable');
            }

            const precioUnitario = Number(item.unitPrice) || 0;
            const cantidad = Number(item.quantity) || 0;
            const porcentajeIva = Number(item.iva) || 0;
            const porcentajeDescuento = Number(item.discount) || 0;

            let impuestoIdSeleccionado: string | undefined;
            if (item.impuestoId) {
                const impuesto = await queryRunner.manager.findOne(Impuesto, {
                    where: { id: item.impuestoId, activo: true }
                });
                if (!impuesto) throw new NotFoundException(`Impuesto ${item.impuestoId} no encontrado`);
                impuestoIdSeleccionado = impuesto.id;
            } else {
                impuestoIdSeleccionado = articulo ? (articulo.impuestoId || undefined) : undefined;
            }

            const totalSinDescuento = MathUtil.mul(precioUnitario, cantidad);
            const descuentoValor = MathUtil.percentage(totalSinDescuento, porcentajeDescuento);
            const itemImporte = MathUtil.sub(totalSinDescuento, descuentoValor);
            const valorIva = MathUtil.percentage(itemImporte, porcentajeIva);

            const itemTotal = MathUtil.sum(itemImporte, valorIva);

            detalles.push({
                articuloId: articulo ? articulo.id : null,
                cuentaContableId: cuentaContable ? cuentaContable.id : null,
                descripcion: item.descripcion || (articulo ? articulo.nombre : (cuentaContable ? `${cuentaContable.codigo} - ${cuentaContable.nombre}` : '')),
                quantity: cantidad,
                unitPrice: precioUnitario,
                porcentajeIva: porcentajeIva,
                impuestoId: impuestoIdSeleccionado,
                descuento: porcentajeDescuento,
                valorSubtotal: totalSinDescuento,
                valorIva: valorIva,
                valorDescuento: descuentoValor,
                itemTotal: itemTotal
            });

            subtotal = MathUtil.sum(subtotal, totalSinDescuento);
            totalIva = MathUtil.sum(totalIva, valorIva);
            descuento = MathUtil.sum(descuento, descuentoValor);
        }

        return { subtotal, totalIva, descuento, detalles };
    }

    async reintentarAsiento(id: string, userId: string): Promise<FacturaCompra> {
        const gasto = await this.findOne(id);

        if (gasto.estado !== GastoEstado.ERROR_ASIENTO) {
            throw new BadRequestException('Solo se pueden reintentar facturas con error en el asiento.');
        }

        const queryRunner = this.dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();

        try {
            // 1. Contabilizar gasto al 100%
            await this.contabilizacionEngine.contabilizarDocumento('FACTURA_COMPRA', gasto.id, userId, queryRunner);

            // 2. Generar asientos de cruce para cada anticipo asociado (compras)
            const aplicacionesActivas = await queryRunner.manager.find(AnticipoAplicacion, {
                where: { facturaCompraId: gasto.id, estado: AplicacionEstado.ACTIVO },
                relations: ['anticipo'],
            });

            if (aplicacionesActivas.length > 0) {
                const proveedorConCuenta = await queryRunner.manager.findOne(Proveedor, {
                    where: { id: gasto.proveedorId },
                    relations: ['cuentaContable'],
                });

                let codigoCxP = '2205';
                if (gasto.items && gasto.items.length > 0) {
                    const articulos = await queryRunner.manager.find(Articulo, {
                        where: { id: In(gasto.items.map(i => i.articuloId)) },
                        relations: ['categoriaArticulo', 'categoriaArticulo.cuentaPrincipal'],
                    });
                    if (articulos.some(a => a.categoriaArticulo?.cuentaPrincipal?.codigo?.startsWith('5'))) {
                        codigoCxP = '2335';
                    }
                }
                const cuentaTerceroDefault = await this.asientosContablesService.obtenerCuentaPorCodigo(codigoCxP);
                const cuentaTerceroId = proveedorConCuenta?.cuentaContableId || cuentaTerceroDefault.id;

                for (const app of aplicacionesActivas) {
                    const anticipo = app.anticipo;
                    const cuentaAnticipoId = anticipo.cuentaContableId ||
                        (await this.asientosContablesService.obtenerCuentaPorCodigo('133005')).id;

                    const asientoCruce = await this.asientosContablesService.generarAsientoCruceAnticipo(
                        {
                            tipo: 'compra',
                            cuentaTerceroId,
                            cuentaAnticipoId,
                            monto: app.montoAplicado,
                            fecha: gasto.fecha || new Date(),
                            referencia: gasto.numero || '',
                            descripcion: `Cruce automático de anticipo ${anticipo.numero} en Compra ${gasto.numero || ''}`,
                            terceroId: gasto.proveedorId,
                            userId,
                        },
                        queryRunner,
                    );

                    app.asientoId = asientoCruce.id;
                    await queryRunner.manager.save(AnticipoAplicacion, app);
                }
            }

            // ✅ FIX: update() selectivo — restaurar estado sin tocar campos financieros
            await queryRunner.manager.update(
                FacturaCompra,
                { id },
                { estado: GastoEstado.REGISTRADO, asientoError: null, fechaAsientoError: undefined },
            );

            await queryRunner.commitTransaction();
            this.logger.log(`Asiento reintentado exitosamente (gasto + cruces) para factura ${gasto.numero}`);
            return await this.findOne(id);

        } catch (error) {
            await queryRunner.rollbackTransaction();
            await this.facturaCompraRepository.update(
                { id },
                { estado: GastoEstado.ERROR_ASIENTO, asientoError: error.message, fechaAsientoError: new Date() },
            );
            this.logger.error(`Fallo reintento de asiento para factura ${gasto.numero}: ${error.message}`);
            throw new BadRequestException(`El asiento sigue fallando: ${error.message}`);
        } finally {
            await queryRunner.release();
        }
    }
}
