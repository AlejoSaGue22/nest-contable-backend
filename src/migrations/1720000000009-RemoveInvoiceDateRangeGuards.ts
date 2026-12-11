import { MigrationInterface, QueryRunner } from 'typeorm';

/** Removes the fixed 1900-2100 range while keeping application-level format validation. */
export class RemoveInvoiceDateRangeGuards1720000000009 implements MigrationInterface {
  name = 'RemoveInvoiceDateRangeGuards1720000000009';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "facturas_ventas" DROP CONSTRAINT IF EXISTS "CHK_facturas_ventas_fecha_rango"`);
    await queryRunner.query(`ALTER TABLE "facturas_ventas" DROP CONSTRAINT IF EXISTS "CHK_facturas_ventas_vencimiento_rango"`);
    await queryRunner.query(`ALTER TABLE "facturas_compras" DROP CONSTRAINT IF EXISTS "CHK_facturas_compras_fecha_rango"`);
    await queryRunner.query(`ALTER TABLE "facturas_compras" DROP CONSTRAINT IF EXISTS "CHK_facturas_compras_vencimiento_rango"`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CHK_facturas_ventas_fecha_rango') THEN
          ALTER TABLE "facturas_ventas"
            ADD CONSTRAINT "CHK_facturas_ventas_fecha_rango"
            CHECK ("fecha" >= DATE '1900-01-01' AND "fecha" < DATE '2101-01-01') NOT VALID;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CHK_facturas_ventas_vencimiento_rango') THEN
          ALTER TABLE "facturas_ventas"
            ADD CONSTRAINT "CHK_facturas_ventas_vencimiento_rango"
            CHECK ("fechaVencimiento" IS NULL OR ("fechaVencimiento" >= DATE '1900-01-01' AND "fechaVencimiento" < DATE '2101-01-01')) NOT VALID;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CHK_facturas_compras_fecha_rango') THEN
          ALTER TABLE "facturas_compras"
            ADD CONSTRAINT "CHK_facturas_compras_fecha_rango"
            CHECK ("fecha" >= DATE '1900-01-01' AND "fecha" < DATE '2101-01-01') NOT VALID;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CHK_facturas_compras_vencimiento_rango') THEN
          ALTER TABLE "facturas_compras"
            ADD CONSTRAINT "CHK_facturas_compras_vencimiento_rango"
            CHECK ("fechaVencimiento" IS NULL OR ("fechaVencimiento" >= DATE '1900-01-01' AND "fechaVencimiento" < DATE '2101-01-01')) NOT VALID;
        END IF;
      END $$;
    `);
  }
}
