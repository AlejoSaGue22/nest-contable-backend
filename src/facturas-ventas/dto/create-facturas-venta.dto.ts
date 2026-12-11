import { IsArray, IsBoolean, IsEnum, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, ValidateIf, ValidateNested, Min, IsDateString, Matches } from "class-validator";
import { CreateItemsFacturasVentaDto } from "./create-items-facturas-venta.dto";
import { Type } from "class-transformer";
import { FormaPago, TipoFactura } from "../enums/factura-venta.enum";
import { AplicarAnticipoDto } from "src/pagos/dto/aplicar-anticipo.dto";
import { MedioPago } from "src/pagos/enums/pago.enum";

export class AbonoInicialFacturaDto {
    @IsNumber()
    @Min(0.01, { message: 'El abono debe ser mayor que cero' })
    monto: number;

    @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'fecha del abono debe tener el formato YYYY-MM-DD' })
    @IsDateString({}, { message: 'fecha del abono no es válida' })
    @ValidateIf((_, value) => value !== undefined && value !== null && value !== '')
    fecha?: string;

    @IsEnum(MedioPago)
    medioPago: MedioPago;

    @IsNumber()
    @IsOptional()
    metodoPagoId?: number;

    @IsUUID()
    @IsOptional()
    cuentaBancariaId?: string;

    @IsString()
    @IsOptional()
    referencia?: string;

    @IsString()
    @IsOptional()
    notas?: string;
}

export class CreateFacturasVentaDto {

    @IsUUID()
    @IsNotEmpty()
    clientId: string;

    @IsOptional()
    @IsString()
    vendedor?: string;

    @IsNumber()
    @IsNotEmpty()
    canalVenta: number;

    @IsString()
    @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'fecha debe tener el formato YYYY-MM-DD' })
    @IsDateString({}, { message: 'fecha no es una fecha válida' })
    @IsNotEmpty()
    fecha: string;

    @IsEnum(TipoFactura)
    @IsOptional()
    tipoFactura?: TipoFactura;

    @IsEnum(FormaPago)
    @IsNotEmpty()
    formaPago: FormaPago;

    @IsBoolean()
    @IsOptional()
    esFinanciacionExterna?: boolean;

    @IsUUID()
    @IsOptional()
    financiadoraId?: string | null;

    @IsString()
    @IsOptional()
    metodoPago?: string;

    @IsUUID()
    @IsOptional()
    cuentaBancariaId?: string;

    @IsString()
    @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'fechaVencimiento debe tener el formato YYYY-MM-DD' })
    @IsDateString({}, { message: 'fechaVencimiento no es una fecha válida' })
    @ValidateIf((_, value) => value !== undefined && value !== null && value !== '')
    fechaVencimiento?: string;

    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => CreateItemsFacturasVentaDto)
    items: CreateItemsFacturasVentaDto[];

    @IsNumber()
    @IsOptional()
    iva: number;

    @IsNumber()
    @IsOptional()
    descuento: number;

    @IsNumber()
    @IsNotEmpty()
    subtotal: number;

    @IsNumber()
    @IsNotEmpty()
    total: number;

    @IsBoolean()
    @IsOptional()
    saveAsDraft?: boolean;

    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => AplicarAnticipoDto)
    anticiposAsociados?: AplicarAnticipoDto[];

    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => AbonoInicialFacturaDto)
    abonosIniciales?: AbonoInicialFacturaDto[];
}


