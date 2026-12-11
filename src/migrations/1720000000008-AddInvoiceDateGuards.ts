import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Prevents new invoice dates outside the supported four-digit business range.
 * NOT VALID is intentional: it protects new writes without failing deployment
 * while historical data is being audited and corrected separately.
 */
export class AddInvoiceDateGuards1720000000008 implements MigrationInterface {
  name = 'AddInvoiceDateGuards1720000000008';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'CHK_facturas_ventas_fecha_rango'
        ) THEN
          ALTER TABLE "facturas_ventas"
            ADD CONSTRAINT "CHK_facturas_ventas_fecha_rango"
            CHECK ("fecha" >= DATE '1900-01-01' AND "fecha" < DATE '2101-01-01') NOT VALID;
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'CHK_facturas_ventas_vencimiento_rango'
        ) THEN
          ALTER TABLE "facturas_ventas"
            ADD CONSTRAINT "CHK_facturas_ventas_vencimiento_rango"
            CHECK ("fechaVencimiento" IS NULL OR ("fechaVencimiento" >= DATE '1900-01-01' AND "fechaVencimiento" < DATE '2101-01-01')) NOT VALID;
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'CHK_facturas_compras_fecha_rango'
        ) THEN
          ALTER TABLE "facturas_compras"
            ADD CONSTRAINT "CHK_facturas_compras_fecha_rango"
            CHECK ("fecha" >= DATE '1900-01-01' AND "fecha" < DATE '2101-01-01') NOT VALID;
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'CHK_facturas_compras_vencimiento_rango'
        ) THEN
          ALTER TABLE "facturas_compras"
            ADD CONSTRAINT "CHK_facturas_compras_vencimiento_rango"
            CHECK ("fechaVencimiento" IS NULL OR ("fechaVencimiento" >= DATE '1900-01-01' AND "fechaVencimiento" < DATE '2101-01-01')) NOT VALID;
        END IF;
      END $$;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "facturas_ventas" DROP CONSTRAINT IF EXISTS "CHK_facturas_ventas_fecha_rango"`);
    await queryRunner.query(`ALTER TABLE "facturas_ventas" DROP CONSTRAINT IF EXISTS "CHK_facturas_ventas_vencimiento_rango"`);
    await queryRunner.query(`ALTER TABLE "facturas_compras" DROP CONSTRAINT IF EXISTS "CHK_facturas_compras_fecha_rango"`);
    await queryRunner.query(`ALTER TABLE "facturas_compras" DROP CONSTRAINT IF EXISTS "CHK_facturas_compras_vencimiento_rango"`);
  }
}
