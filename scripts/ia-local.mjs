// Enciende el servidor de LM Studio y carga el modelo local CON VISIÓN con la configuración medida:
// 32 768 tokens de contexto y una consulta a la vez (--parallel 1). Qwen3.5 usa atención híbrida:
// en una RTX 5060 de 8 GB va a ~35 tokens/s con ese contexto.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const preferred = process.env.LOCAL_LLM_MODEL || '';
const context = process.env.LOCAL_LLM_CONTEXT || '32768';
const lms = [join(homedir(), '.lmstudio', 'bin', process.platform === 'win32' ? 'lms.exe' : 'lms'), 'lms'].find((p) => p === 'lms' || existsSync(p));
const run = (args) => execFileSync(lms, args, { stdio: 'inherit' });

try {
  run(['server', 'start']);
  // LM Studio indica qué modelos ven imágenes (tipo "vlm")
  const models = (await (await fetch('http://localhost:1234/api/v0/models')).json()).data ?? [];
  const vision = models.filter((m) => m.type === 'vlm');
  const model = vision.find((m) => m.id === preferred) ?? vision.find((m) => m.state === 'loaded') ?? vision.find((m) => /qwen/i.test(m.id)) ?? vision[0];
  if (!model) {
    console.error('\nLM Studio no tiene ningún modelo con visión. El modelo necesita su archivo mmproj (proyector de imágenes).');
    process.exit(1);
  }
  if (preferred && model.id !== preferred) console.log(`\n"${preferred}" no puede ver imágenes; se usa "${model.id}".`);

  // Se descargan los demás modelos para dejar toda la memoria de la GPU al de visión
  for (const m of models.filter((x) => x.state === 'loaded' && x.id !== model.id)) {
    console.log(`Descargando ${m.id} (no se usa)…`);
    run(['unload', m.id]);
  }
  const loaded = execFileSync(lms, ['ps'], { encoding: 'utf8' });
  const line = loaded.split('\n').find((l) => l.startsWith(model.id + ' ')) ?? '';
  if (line.includes(` ${context} `) && /\s1\s/.test(line.split(context)[1] ?? '')) {
    console.log(`\n${model.id} ya está cargado con ${context} tokens de contexto.`);
  } else {
    if (line) run(['unload', model.id]);
    run(['load', model.id, '--context-length', context, '--parallel', '1', '--gpu', 'max', '-y']);
  }
  console.log(`\nModelo local listo: ${model.id} (con visión) en http://localhost:1234/v1. El agente lo usará si Gemini no está disponible.`);
} catch (e) {
  console.error('\nNo se pudo preparar el modelo local. ¿Está abierto LM Studio y descargado el modelo?', e.message);
  process.exit(1);
}
