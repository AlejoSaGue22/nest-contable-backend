import { Module, OnModuleInit } from '@nestjs/common';
import { ClientesModule } from './clientes/clientes.module';
import { UsersModule } from './users/users.module';
import { UsersService } from './users/users.service';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './auth/auth.module';
import { FacturasVentasModule } from './facturas-ventas/facturas-ventas.module';
import { RolesModule } from './core/roles/roles.module';
import { RolesService } from './core/roles/roles.service';
import { ProveedoresModule } from './proveedores/proveedores.module';
import { FacturasComprasModule } from './facturas-compras/facturas-compras.module';
import { CuentasModule } from './cuentas/cuentas.module';
import { AsientosContablesModule } from './asientos-contables/asientos-contables.module';
import { ArticulosModule } from './articulos/articulos.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { CuentasService } from './cuentas/cuentas.service';
import { DataSource } from 'typeorm';
import { ApiDianModule } from './api-dian/api-dian.module';
import { CatalogsModule } from './core/catalogs/catalogs.module';
import { CatalogsService } from './core/catalogs/catalogs.service';
import { PagosModule } from './pagos/pagos.module';
import { CuentasBancariasModule } from './cuentas-bancarias/cuentas-bancarias.module';
import { MenuModule } from './core/menu/menu.module';
import { MunicipalitiesModule } from './core/municipalities/municipalities.module';
import { MenuService } from './core/menu/menu.service';
import { MunicipalitiesService } from './core/municipalities/municipalities.service';
import { ReportesModule } from './reportes/reportes-general/reportes.module';
import { ReportesCarteraModule } from './reportes/reportes-cartera/reportes-cartera.module';
import { BancosModule } from './bancos/bancos.module';
import { NotasAjusteModule } from './notas-ajuste/notas-ajuste.module';
import { ImpuestosModule } from './settings/impuestos/impuestos.module';
import { ImpuestosService } from './settings/impuestos/impuestos.service';
import { NotasAjusteComprasModule } from './notas-ajuste-compras/notas-ajuste-compras.module';
import { DocumentosSoportesModule } from './documentos-soportes/documentos-soportes.module';
import { NotasAjusteSoporteModule } from './notas-ajuste-soporte/notas-ajuste-soporte.module';
import { VendedoresModule } from './settings/vendedores/vendedores.module';
import { NominaModule } from './nomina/nomina.module';
import { ParametrizacionContableModule } from './settings/parametrizacion-contable/parametrizacion-contable.module';
import { CargosModule } from './settings/cargos/cargos.module';
import { CentrosCostosModule } from './settings/centros-costos/centros-costos.module';
import { ComprobantesModule } from './comprobantes/comprobantes.module';
import { ActivosFijosModule } from './activos-fijos/activos-fijos.module';
import { EmpresaModule } from './settings/empresa/empresa.module';
import { InventarioModule } from './inventario/inventario.module';
import { PrescripcionesModule } from './gestion-operativa/prescripciones/prescripciones.module';
import { FinanciadorasModule } from './financiadoras/financiadoras.module';

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'postgres',
      ...(process.env.DATABASE_URL
        ? { url: process.env.DATABASE_URL }
        : {
            host: process.env.DB_HOST || 'iriguchi.proxy.rlwy.net',
            port: Number(process.env.DB_PORT) || 26753,
            username: process.env.DB_USERNAME || 'postgres',
            password: process.env.DB_PASSWORD?.toString() || 'XVSGYXqAauYwCBofVSPFsbmJgKaSJLvb',
            database: process.env.DB_DATABASE || 'railway',
          }),
      autoLoadEntities: true,
      synchronize: true, // Demo/Staging sincroniza esquema automáticamente
    }),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot([
      {
        ttl: Number(process.env.THROTTLE_TTL) || 60000,
        limit: Number(process.env.THROTTLE_LIMIT) || 100,
      },
    ]),
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    ClientesModule,
    UsersModule,
    AuthModule,
    FacturasVentasModule,
    RolesModule,
    MenuModule,
    ProveedoresModule,
    FacturasComprasModule,
    ArticulosModule,
    CuentasModule,
    AsientosContablesModule,
    ReportesModule,
    ReportesCarteraModule,
    DashboardModule,
    ApiDianModule,
    MunicipalitiesModule,
    CatalogsModule,
    PagosModule,
    CuentasBancariasModule,
    BancosModule,
    NotasAjusteModule,
    ImpuestosModule,
    NotasAjusteComprasModule,
    DocumentosSoportesModule,
    NotasAjusteSoporteModule,
    VendedoresModule,
    NominaModule,
    ParametrizacionContableModule,
    CargosModule,
    CentrosCostosModule,
    ComprobantesModule,
    ActivosFijosModule,
    EmpresaModule,
    InventarioModule,
    PrescripcionesModule,
    FinanciadorasModule,
  ],
  controllers: [],
})
export class AppModule implements OnModuleInit {
  constructor(
    private readonly rolesService: RolesService,
    private readonly menuService: MenuService,
    private readonly cuentasService: CuentasService,
    private readonly municipalitiesService: MunicipalitiesService,
    private readonly catalogsService: CatalogsService,
    private readonly impuestosService: ImpuestosService,
    private readonly usersService: UsersService,
    private datasource: DataSource,
  ) { }

  async onModuleInit() {
    // Seed roles por defecto
    await this.rolesService.seedDefaultRoles();

    // Seed menu por defecto
    await this.menuService.seedDefaultMenu();

    await this.cuentasService.seedCuentasBasicasSincronizacion(this.datasource);

    // Seed impuestos por defecto
    await this.impuestosService.seedDefaultTaxes();

    // Seed municipios si está vacío
    const municipiosCount = (await this.municipalitiesService.findAll()).length;
    const municipiosIncompletos = await this.municipalitiesService.hasIncompleteV2Data();
    if (municipiosCount === 0 || municipiosIncompletos) {
      console.log('Cargando municipios V2 desde el archivo local...');
      await this.municipalitiesService.syncMunicipalities();
    }

    // Seed otros catálogos
    await this.catalogsService.seedAll();

    // Seed usuario administrador demo
    await this.usersService.seedDefaultAdminUser();

    console.log('Sistema inicializado con datos por defecto');
  }
}
