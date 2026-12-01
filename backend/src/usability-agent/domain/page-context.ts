import { Criterion } from './criteria';

/**
 * Contexto de la evaluación: qué tipo de página es y para quién está hecha.
 * La misma interfaz se juzga distinto según el usuario: un panel empresarial puede ser denso para alguien que lo usa
 * a diario, pero un juego para niños necesita textos grandes y respuestas inmediatas. Con el contexto, la IA ajusta la
 * severidad de cada hallazgo, redacta recomendaciones para ese usuario y evalúa criterios propios del tipo de página.
 */
export type PageType =
  | 'general' | 'tienda' | 'juegos' | 'empresarial' | 'educativa' | 'noticias' | 'entretenimiento'
  | 'institucional' | 'tramites' | 'finanzas' | 'salud';
export type Audience =
  | 'general' | 'ninos' | 'jovenes' | 'adultos' | 'adultos-mayores' | 'profesionales' | 'discapacidad';
export type DevicePriority = 'ambos' | 'escritorio' | 'movil';

export interface EvaluationContext {
  pageType: PageType;
  audience: Audience;
  /** Tarea principal que el usuario viene a hacer (opcional), p. ej. "comprar un producto". */
  primaryTask?: string;
  device: DevicePriority;
  /** Notas libres del evaluador sobre el usuario o el objetivo (opcional). */
  notes?: string;
}

export const DEFAULT_CONTEXT: EvaluationContext = { pageType: 'general', audience: 'general', device: 'ambos' };

interface PageProfile {
  label: string;
  /** Qué espera el usuario de este tipo de página. */
  focus: string;
  /** Criterios propios del tipo de página (se evalúan aparte, no cambian la nota global). */
  checks: Omit<Criterion, 'framework' | 'verifiableFromUI'>[];
}

const t = (id: string, name: string, description: string, lookFor: string) => ({ id, name, description, lookFor });

export const PAGE_PROFILES: Record<PageType, PageProfile> = {
  general: {
    label: 'Sitio general',
    focus: 'Que el visitante entienda rápido de qué trata el sitio, encuentre lo que busca y sepa qué hacer después.',
    checks: [
      t('T1', 'Propósito claro', 'En la primera pantalla se entiende qué es el sitio y para quién.', 'Título, mensaje principal y su visibilidad sin desplazarse.'),
      t('T2', 'Acción principal visible', 'La acción más importante destaca sobre las demás.', 'Botón o enlace principal, contraste y posición.'),
      t('T3', 'Navegación predecible', 'El menú usa nombres comunes y está donde se espera.', 'Menú principal, etiquetas, ubicación.'),
      t('T4', 'Información de contacto', 'Es fácil saber quién está detrás del sitio y cómo contactarlo.', 'Pie de página, enlaces de contacto o "Acerca de".'),
    ],
  },
  tienda: {
    label: 'Tienda en línea',
    focus: 'Encontrar el producto, confiar en el sitio, conocer el precio total y comprar con pocos pasos y sin sorpresas.',
    checks: [
      t('T1', 'Búsqueda y filtros de productos', 'Se puede buscar y filtrar el catálogo (precio, categoría, talla…).', 'Campo de búsqueda, filtros visibles, ordenamiento.'),
      t('T2', 'Precio y disponibilidad claros', 'Precio, descuentos, costo de envío y stock se ven sin ambigüedad.', 'Precio junto al producto, envío, impuestos, disponibilidad.'),
      t('T3', 'Carrito y compra visibles', 'El carrito y el botón de compra son fáciles de encontrar y usar.', 'Ícono de carrito con contador, botón "Agregar al carrito"/"Comprar".'),
      t('T4', 'Señales de confianza', 'Hay información que da seguridad para pagar.', 'Políticas de devolución, medios de pago, datos de la empresa, reseñas, sello de seguridad.'),
      t('T5', 'Fotos y detalle del producto', 'Las imágenes y descripciones permiten decidir la compra.', 'Calidad de las fotos, zoom, características, tallas, opiniones.'),
    ],
  },
  juegos: {
    label: 'Juegos / gaming',
    focus: 'Empezar a jugar rápido, entender los controles y recibir respuesta inmediata y clara a cada acción.',
    checks: [
      t('T1', 'Llegar a jugar en pocos pasos', 'El botón para jugar o descargar es evidente y lleva directo al juego.', 'Botón "Jugar"/"Descargar", pasos previos, registros obligatorios.'),
      t('T2', 'Controles e instrucciones', 'Se explica cómo se juega y qué hace cada control.', 'Tutorial, ayuda, leyenda de teclas o gestos.'),
      t('T3', 'Retroalimentación inmediata', 'Cada acción tiene una respuesta visual o sonora clara (puntaje, vidas, progreso).', 'Indicadores de estado, animaciones, mensajes de progreso.'),
      t('T4', 'Legibilidad sobre fondos cargados', 'Textos e íconos se leen bien sobre arte y fondos llamativos.', 'Contraste del texto sobre imágenes, tamaño de la interfaz del juego.'),
      t('T5', 'Publicidad y elementos intrusivos', 'Los anuncios o ventanas emergentes no interrumpen ni engañan.', 'Anuncios que tapan el contenido, botones falsos de descarga, ventanas emergentes.'),
    ],
  },
  empresarial: {
    label: 'Uso empresarial / sistema interno',
    focus: 'Hacer tareas repetitivas rápido y sin errores: datos densos pero ordenados, atajos y estados claros.',
    checks: [
      t('T1', 'Eficiencia en tareas frecuentes', 'Las tareas diarias se hacen con pocos clics; hay accesos directos.', 'Acciones rápidas, atajos, accesos desde el inicio o el menú.'),
      t('T2', 'Tablas y datos legibles', 'Las tablas o listados permiten ordenar, filtrar y leer los datos con facilidad.', 'Encabezados, alineación de cifras, filtros, paginación, búsqueda.'),
      t('T3', 'Navegación entre módulos', 'Siempre se sabe en qué módulo se está y cómo pasar a otro.', 'Menú lateral, migas de pan, título de la sección, elemento activo resaltado.'),
      t('T4', 'Prevención de errores en datos', 'Los formularios validan, confirman acciones destructivas y permiten deshacer.', 'Validación, campos obligatorios, confirmaciones al eliminar.'),
      t('T5', 'Estados del sistema', 'Se informa cuando algo se guarda, carga o falla.', 'Mensajes de éxito/error, indicadores de carga, estados vacíos.'),
    ],
  },
  educativa: {
    label: 'Educativa / aprendizaje',
    focus: 'Encontrar el contenido o curso, entender en qué punto se está y avanzar con orden.',
    checks: [
      t('T1', 'Estructura del contenido', 'Los temas o cursos están organizados en un orden lógico.', 'Índice, módulos, secuencia de lecciones.'),
      t('T2', 'Progreso del estudiante', 'Se ve qué se completó y qué falta.', 'Barra de progreso, marcas de completado, siguiente lección.'),
      t('T3', 'Lectura cómoda', 'Los textos largos son fáciles de leer.', 'Tamaño de letra, interlineado, ancho de línea, jerarquía de títulos.'),
      t('T4', 'Ayuda y contacto con el docente', 'Hay forma de resolver dudas.', 'Foros, contacto, preguntas frecuentes.'),
    ],
  },
  noticias: {
    label: 'Noticias / blog',
    focus: 'Encontrar y leer artículos cómodamente, distinguir lo importante y confiar en la fuente.',
    checks: [
      t('T1', 'Jerarquía de titulares', 'La noticia principal y las secciones se distinguen de un vistazo.', 'Tamaño de titulares, portada, categorías.'),
      t('T2', 'Lectura sin interrupciones', 'Los anuncios y ventanas emergentes no dificultan leer.', 'Publicidad entre párrafos, ventanas, muros de suscripción.'),
      t('T3', 'Fecha y autor visibles', 'Cada artículo indica fecha y autor.', 'Metadatos del artículo.'),
      t('T4', 'Búsqueda y archivo', 'Se pueden encontrar artículos anteriores.', 'Buscador, etiquetas, archivo por fecha.'),
    ],
  },
  entretenimiento: {
    label: 'Entretenimiento / streaming',
    focus: 'Descubrir contenido y empezar a verlo o escucharlo sin fricción.',
    checks: [
      t('T1', 'Descubrimiento de contenido', 'Se puede explorar por categorías, búsqueda o recomendaciones.', 'Carruseles, categorías, buscador.'),
      t('T2', 'Reproducir en pocos pasos', 'Desde la ficha se llega al contenido con un clic.', 'Botón de reproducir, pasos previos.'),
      t('T3', 'Información del contenido', 'Cada título muestra datos para decidir (duración, sinopsis, idioma).', 'Ficha del contenido.'),
      t('T4', 'Publicidad y enlaces engañosos', 'No hay anuncios invasivos ni botones falsos.', 'Ventanas emergentes, redirecciones, botones de descarga falsos.'),
    ],
  },
  institucional: {
    label: 'Institucional / servicios',
    focus: 'Entender qué ofrece la organización, confiar en ella y contactarla o solicitar el servicio.',
    checks: [
      t('T1', 'Oferta de servicios clara', 'Se entiende qué servicios se ofrecen y a quién.', 'Sección de servicios, descripciones.'),
      t('T2', 'Llamado a la acción', 'Es fácil pedir información, cotizar o agendar.', 'Botones de contacto, formularios, WhatsApp.'),
      t('T3', 'Credibilidad', 'Hay datos que generan confianza.', 'Dirección, testimonios, clientes, certificaciones.'),
      t('T4', 'Contacto y ubicación', 'Teléfono, correo, horarios y ubicación son visibles.', 'Pie de página, página de contacto, mapa.'),
    ],
  },
  tramites: {
    label: 'Gobierno / trámites',
    focus: 'Completar un trámite sin ayuda: requisitos claros, pasos ordenados y lenguaje sencillo.',
    checks: [
      t('T1', 'Requisitos y pasos claros', 'Antes de empezar se sabe qué documentos se necesitan y cuántos pasos hay.', 'Lista de requisitos, pasos numerados.'),
      t('T2', 'Lenguaje sencillo', 'Se evita la jerga legal o técnica.', 'Textos de instrucciones, botones.'),
      t('T3', 'Estado del trámite', 'Se puede consultar en qué estado está una solicitud.', 'Consulta de estado, número de trámite.'),
      t('T4', 'Accesibilidad para todos', 'El sitio se puede usar con teclado, lector de pantalla y letra grande.', 'Resultados de accesibilidad, tamaño de textos.'),
    ],
  },
  finanzas: {
    label: 'Banca / finanzas',
    focus: 'Operar con seguridad y certeza: montos claros, confirmaciones y protección contra errores.',
    checks: [
      t('T1', 'Seguridad visible', 'El usuario percibe que el sitio es seguro.', 'Avisos de seguridad, cierre de sesión visible, sin elementos dudosos.'),
      t('T2', 'Montos y comisiones claros', 'Las cifras, comisiones y saldos se leen sin ambigüedad.', 'Formato de cifras, moneda, desglose.'),
      t('T3', 'Confirmación de operaciones', 'Las operaciones importantes piden confirmación y muestran comprobante.', 'Pantallas de confirmación, resumen antes de enviar.'),
      t('T4', 'Ayuda y contacto', 'Hay canales claros para emergencias (bloqueo, fraude).', 'Teléfonos, chat, preguntas frecuentes.'),
    ],
  },
  salud: {
    label: 'Salud',
    focus: 'Encontrar información o agendar una cita con confianza, incluso en situaciones de estrés.',
    checks: [
      t('T1', 'Agendar o contactar fácil', 'Pedir una cita o contactar es directo.', 'Botón de agendar, teléfono visible, horarios.'),
      t('T2', 'Información confiable y clara', 'La información médica es comprensible y tiene respaldo.', 'Lenguaje claro, autores o fuentes.'),
      t('T3', 'Urgencias visibles', 'Los datos de emergencia se encuentran de inmediato.', 'Teléfonos de emergencia, ubicación.'),
      t('T4', 'Privacidad', 'Se informa cómo se tratan los datos personales.', 'Aviso de privacidad, consentimiento.'),
    ],
  },
};

export const AUDIENCES: Record<Audience, { label: string; needs: string }> = {
  general: { label: 'Público general', needs: 'Usuarios con experiencia variada: lenguaje sencillo, convenciones conocidas y caminos evidentes.' },
  ninos: { label: 'Niños', needs: 'Lectura limitada: íconos grandes y claros, pocas palabras, colores atractivos, objetivos táctiles grandes, nada de publicidad engañosa ni datos personales.' },
  jovenes: { label: 'Adolescentes y jóvenes', needs: 'Uso principalmente móvil y rápido: carga veloz, interacción fluida, estética actual, poca tolerancia a pasos innecesarios.' },
  adultos: { label: 'Adultos', needs: 'Buscan resolver una tarea concreta con eficiencia y confianza.' },
  'adultos-mayores': { label: 'Adultos mayores', needs: 'Letra grande, contraste alto, botones grandes, pasos simples y explícitos, sin tiempos límite, lenguaje sin tecnicismos y confirmación de cada acción.' },
  profesionales: { label: 'Profesionales / empleados', needs: 'Uso diario e intensivo: eficiencia, atajos, información densa pero ordenada y consistencia entre pantallas.' },
  discapacidad: { label: 'Personas con discapacidad', needs: 'Navegación completa con teclado y lector de pantalla, contraste suficiente, textos alternativos, foco visible y objetivos grandes.' },
};

export const DEVICES: Record<DevicePriority, string> = {
  ambos: 'Escritorio y móvil por igual',
  escritorio: 'Principalmente escritorio',
  movil: 'Principalmente móvil (dar más peso a la captura móvil)',
};

/** Criterios propios del tipo de página, con el formato de los demás criterios. */
export function contextCriteria(ctx: EvaluationContext): Criterion[] {
  return PAGE_PROFILES[ctx.pageType].checks.map((c) => ({ ...c, framework: 'CONTEXTO', verifiableFromUI: true }));
}

/** Texto que se agrega a cada consulta a la IA para que evalúe pensando en ese usuario. */
export function contextBlock(ctx: EvaluationContext | undefined): string {
  if (!ctx) return '';
  const p = PAGE_PROFILES[ctx.pageType];
  const a = AUDIENCES[ctx.audience];
  return `CONTEXTO DE LA EVALUACIÓN (tenlo presente en cada juicio):
- Tipo de página: ${p.label}. Lo que el usuario espera: ${p.focus}
- Usuario objetivo: ${a.label}. Necesidades: ${a.needs}
- Dispositivo prioritario: ${DEVICES[ctx.device]}.${ctx.primaryTask ? `\n- Tarea principal del usuario: ${ctx.primaryTask}.` : ''}${ctx.notes ? `\n- Notas del evaluador: ${ctx.notes}.` : ''}
Ajusta la severidad según cuánto afecta cada problema a ESTE usuario en ESTA tarea, y redacta las recomendaciones pensando en él.`;
}

export function contextSummary(ctx: EvaluationContext): string {
  return `${PAGE_PROFILES[ctx.pageType].label} · ${AUDIENCES[ctx.audience].label} · ${DEVICES[ctx.device]}${ctx.primaryTask ? ` · Tarea: ${ctx.primaryTask}` : ''}`;
}
