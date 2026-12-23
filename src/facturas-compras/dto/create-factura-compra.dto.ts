import { IsArray, IsBoolean, IsDateString, IsEnum, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, ValidateIf, ValidateNested, Matches } from "class-validator";
import { CreateFacturaCompraItemDto } from "./create-items-factura-compra.dto";
import { FormaPago } from "src/facturas-ventas/enums/factura-venta.enum";
import { Type } from "class-transformer";
import { AplicarAnticipoDto } from "src/pagos/dto/aplicar-anticipo.dto";

export class CreateFacturaCompraDto {

    @IsUUID()
    @IsNotEmpty()
    proveedorId: string;

    @IsString()
    @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'fecha debe tener el formato YYYY-MM-DD' })
    @IsDateString({}, { message: 'fecha no es una fecha válida' })
    @IsNotEmpty()
    fecha: string;

    @IsString()
    @IsOptional()
    observaciones?: string;

    @IsString()
    @IsNotEmpty()
    numeroFacturaProveedor: string;

    @IsString()
    @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'fechaVencimiento debe tener el formato YYYY-MM-DD' })
    @IsDateString({}, { message: 'fechaVencimiento no es una fecha válida' })
    @ValidateIf((_, value) => value !== undefined && value !== null && value !== '')
    fechaVencimiento?: string;

    @IsEnum(FormaPago)
    @IsNotEmpty()
    formaPago: FormaPago;

    @IsString()
    @IsOptional()
    metodoPago?: string;

    @IsOptional()
    @IsString()
    cuentaBancariaId?: string;

    @IsArray()
    @IsNotEmpty()
    items: CreateFacturaCompraItemDto[];

    @IsNumber()
    @IsOptional()
    iva: number;

    @IsNumber()
    @IsOptional()
    descuento: number;

    @IsNumber()
    @IsOptional()
    subtotal: number;

    @IsNumber()
    @IsOptional()
    total: number;

    @IsBoolean()
    @IsOptional()
    isDraft?: boolean;

    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => AplicarAnticipoDto)
    anticiposAsociados?: AplicarAnticipoDto[];
}
