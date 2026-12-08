import { IsEmail, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class LoginDto {
  @IsEmail() @MaxLength(254)
  email!: string;

  // Límite de largo: argon2 es costoso a propósito; una clave de 1 MB sería un DoS
  @IsString() @MinLength(1) @MaxLength(256)
  password!: string;

  @IsOptional() @IsUUID()
  clinicId?: string;
}