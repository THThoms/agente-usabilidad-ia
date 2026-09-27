import { IsNotEmpty, IsString, IsUrl, MaxLength } from 'class-validator';

export class EvaluateUrlDto {
  @IsString()
  @IsNotEmpty({ message: 'La URL es obligatoria.' })
  @MaxLength(2048)
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true, require_tld: false },
    { message: 'Ingrese una URL válida que empiece con http:// o https://' },
  )
  url!: string;
}
