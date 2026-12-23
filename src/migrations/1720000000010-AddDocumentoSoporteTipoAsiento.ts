import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddDocumentoSoporteTipoAsiento1720000000010 implements MigrationInterface {
  name = 'AddDocumentoSoporteTipoAsiento1720000000010';
  transaction = false;

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "asientos_contables_tipo_enum" ADD VALUE IF NOT EXISTS 'DOCUMENTO_SOPORTE'`,
    );
    await queryRunner.query(
      `ALTER TYPE "asientos_contables_tipo_enum" ADD VALUE IF NOT EXISTS 'ANULACION_DOCUMENTO_SOPORTE'`,
    );
  }

  async down(): Promise<void> {
    // PostgreSQL no soporta eliminar valores de un tipo ENUM directamente.
  }
}
