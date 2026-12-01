import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsIn, IsNotEmpty, IsOptional, IsString, IsUrl, MaxLength, Validate, ValidateIf, ValidateNested,
  ValidatorConstraint, ValidatorConstraintInterface,
} from 'class-validator';
import { FlowAction } from '../domain/report.types';
import { Audience, AUDIENCES, DevicePriority, DEVICES, PAGE_PROFILES, PageType } from '../domain/page-context';

const ACTIONS: FlowAction[] = ['goto', 'click', 'fill', 'press', 'wait', 'evaluate'];

/**
 * Paso de un flujo que se ejecuta antes de evaluar (por ejemplo, iniciar sesión o abrir el carrito).
 * `evaluate` marca una página del recorrido que se evalúa; su value es una etiqueta opcional ("Carrito").
 * selector: selector de Playwright (CSS, "text=Entrar", "role=button[name=Buscar]"…).
 */
export class FlowStepDto {
  @IsIn(ACTIONS, { message: `La acción debe ser una de: ${ACTIONS.join(', ')}.` })
  action!: FlowAction;

  @ValidateIf((o) => o.action === 'click' || o.action === 'fill' || o.selector !== undefined)
  @IsString()
  @IsNotEmpty({ message: 'Los pasos click y fill necesitan un selector.' })
  @MaxLength(500)
  selector?: string;

  @ValidateIf((o) => o.action === 'goto' || o.value !== undefined)
  @IsString()
  @MaxLength(2048)
  value?: string;
}

/** Máximo de páginas evaluadas en un recorrido (cada una hace unas 5 consultas a Gemini). */
export const MAX_EVALUATE_STEPS = 5;

@ValidatorConstraint({ name: 'maxEvaluateSteps' })
class MaxEvaluateSteps implements ValidatorConstraintInterface {
  validate(steps: unknown) {
    return !Array.isArray(steps) || steps.filter((s) => s?.action === 'evaluate').length <= MAX_EVALUATE_STEPS;
  }

  defaultMessage() {
    return `Un recorrido puede evaluar como máximo ${MAX_EVALUATE_STEPS} páginas.`;
  }
}

/**
 * Usuario y contraseña para evaluar páginas que requieren iniciar sesión.
 * Solo viven en memoria durante la captura: no se guardan en la base, el informe ni los registros.
 */
export class LoginCredentialsDto {
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true, require_tld: false },
    { message: 'La URL de inicio de sesión debe empezar con http:// o https://' },
  )
  loginUrl?: string;

  @IsString()
  @IsNotEmpty({ message: 'Ingrese el usuario o correo para iniciar sesión.' })
  @MaxLength(256)
  username!: string;

  @IsString()
  @IsNotEmpty({ message: 'Ingrese la contraseña para iniciar sesión.' })
  @MaxLength(256)
  password!: string;
}

/** Tipo de página y usuario objetivo: la evaluación se ajusta a ellos. */
export class EvaluationContextDto {
  @IsIn(Object.keys(PAGE_PROFILES), { message: 'Tipo de página no válido.' })
  pageType!: PageType;

  @IsIn(Object.keys(AUDIENCES), { message: 'Usuario objetivo no válido.' })
  audience!: Audience;

  @IsIn(Object.keys(DEVICES), { message: 'Dispositivo prioritario no válido.' })
  device!: DevicePriority;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  primaryTask?: string;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  notes?: string;
}

export class EvaluateUrlDto {
  @IsString()
  @IsNotEmpty({ message: 'La URL es obligatoria.' })
  @MaxLength(2048)
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true, require_tld: false },
    { message: 'Ingrese una URL válida que empiece con http:// o https://' },
  )
  url!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20, { message: 'El flujo admite como máximo 20 pasos.' })
  @ValidateNested({ each: true })
  @Type(() => FlowStepDto)
  @Validate(MaxEvaluateSteps)
  steps?: FlowStepDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => LoginCredentialsDto)
  credentials?: LoginCredentialsDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => EvaluationContextDto)
  context?: EvaluationContextDto;
}
