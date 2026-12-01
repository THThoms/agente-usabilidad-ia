import {
  Body, Controller, Delete, Get, HttpCode, MessageEvent, NotFoundException, Param, ParseEnumPipe, ParseIntPipe, ParseUUIDPipe, Post, Res,
  Sse, UseGuards, UsePipes, ValidationPipe,
} from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Response } from 'express';
import { map, Observable } from 'rxjs';
import { EvaluateUrlDto } from './dto/evaluate-url.dto';
import { ExcelReportService } from './services/excel-report.service';
import { PdfReportService } from './services/pdf-report.service';
import { UsabilityAgentService } from './services/usability-agent.service';

enum Device {
  desktop = 'desktop',
  mobile = 'mobile',
}

@Controller('usability-agent')
export class UsabilityAgentController {
  constructor(
    private readonly agent: UsabilityAgentService,
    private readonly excel: ExcelReportService,
    private readonly pdf: PdfReportService,
  ) {}

  /**
   * Inicia la evaluación y responde de inmediato (202) con el id del trabajo.
   * El progreso se sigue en GET evaluations/:id/events (SSE) o evaluations/:id/status.
   * Limitado por IP (USABILITY_RATE_LIMIT por minuto).
   */
  @Post('evaluations')
  @HttpCode(202)
  @UseGuards(ThrottlerGuard)
  @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
  evaluate(@Body() dto: EvaluateUrlDto) {
    // Las credenciales (si las hay) solo se usan para iniciar sesión en esta evaluación; no se guardan
    return this.agent.start(dto.url, dto.steps ?? [], dto.credentials, dto.context ? cleanContext(dto.context) : undefined);
  }

  @Get('evaluations')
  list() {
    return this.agent.list();
  }

  @Get('evaluations/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.agent.getReport(id);
  }

  @Delete('evaluations/:id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.agent.delete(id);
  }

  /** Detiene una evaluación en cola o en curso. No se guarda nada de lo avanzado. */
  @Post('evaluations/:id/cancel')
  @HttpCode(202)
  cancel(@Param('id', ParseUUIDPipe) id: string) {
    return this.agent.cancel(id);
  }

  @Get('evaluations/:id/status')
  status(@Param('id', ParseUUIDPipe) id: string) {
    return this.agent.status(id);
  }

  /** Progreso real de la evaluación (Server-Sent Events). */
  @Sse('evaluations/:id/events')
  events(@Param('id', ParseUUIDPipe) id: string): Observable<MessageEvent> {
    return this.agent.watch(id).pipe(map((state) => ({ data: state })));
  }

  /** Descarga el Excel (de una página o de un recorrido completo). */
  @Get('evaluations/:id/excel')
  async excelFile(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const data = await this.agent.getForExport(id);
    const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    if ('journey' in data) {
      sendFile(res, await this.excel.buildJourney(data.journey, data.pages), type, fileName(data.journey, 'xlsx', 'Recorrido'));
    } else {
      const { report, desktopScreenshot, mobileScreenshot } = data.page;
      sendFile(res, await this.excel.build(report, desktopScreenshot, mobileScreenshot, { desktop: data.page.desktopSections, mobile: data.page.mobileSections, redesign: data.page.redesign }), type, fileName(report, 'xlsx'));
    }
  }

  /** Descarga el informe en PDF (para adjuntarlo al informe del curso). */
  @Get('evaluations/:id/pdf')
  async pdfFile(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const data = await this.agent.getForExport(id);
    if ('journey' in data) {
      sendFile(res, await this.pdf.buildJourney(data.journey, data.pages), 'application/pdf', fileName(data.journey, 'pdf', 'Recorrido'));
    } else {
      const { report, desktopScreenshot, mobileScreenshot } = data.page;
      sendFile(res, await this.pdf.build(data.page), 'application/pdf', fileName(report, 'pdf'));
    }
  }

  /** Imagen de la página con las mejoras aplicadas (generada por IA). */
  @Get('evaluations/:id/redesign')
  async redesignImage(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const img = await this.agent.redesignImage(id);
    if (!img) throw new NotFoundException('Esta evaluación todavía no tiene imagen del rediseño.');
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-cache' });
    res.end(img);
  }

  /** Genera (o vuelve a generar) la imagen del rediseño. Tarda 1-3 minutos. */
  @Post('evaluations/:id/redesign')
  @UseGuards(ThrottlerGuard)
  redesign(@Param('id', ParseUUIDPipe) id: string) {
    return this.agent.regenerateRedesign(id);
  }

  @Get('evaluations/:id/screenshot/:device')
  async screenshot(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('device', new ParseEnumPipe(Device)) device: Device,
    @Res() res: Response,
  ) {
    const img = await this.agent.screenshot(id, device);
    if (!img) throw new NotFoundException('Captura no encontrada.');
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' });
    res.end(img);
  }

  /** Sección n (desde 1) de la captura: una pantalla por imagen, en alta resolución. */
  @Get('evaluations/:id/screenshot/:device/:section')
  async screenshotSection(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('device', new ParseEnumPipe(Device)) device: Device,
    @Param('section', ParseIntPipe) section: number,
    @Res() res: Response,
  ) {
    if (section < 1 || section > 20) throw new NotFoundException('Sección no encontrada.');
    const img = await this.agent.screenshot(id, device, section);
    if (!img) throw new NotFoundException('Sección no encontrada.');
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' });
    res.end(img);
  }
}

/** Quita espacios sobrantes y textos vacíos del contexto. */
function cleanContext(c: EvaluateUrlDto['context'] & object) {
  const primaryTask = c.primaryTask?.trim();
  const notes = c.notes?.trim();
  return { pageType: c.pageType, audience: c.audience, device: c.device, ...(primaryTask ? { primaryTask } : {}), ...(notes ? { notes } : {}) };
}

function fileName(report: { url: string; finalUrl?: string; createdAt: string }, ext: string, kind = 'Evaluacion') {
  const host = new URL(report.finalUrl ?? report.url).hostname.replace(/[^a-z0-9.-]/gi, '_');
  const date = new Date(report.createdAt).toLocaleDateString('en-CA'); // AAAA-MM-DD, zona horaria del servidor
  return `${kind}_Usabilidad_${host}_${date}.${ext}`;
}

function sendFile(res: Response, buffer: Buffer, type: string, name: string) {
  res.set({
    'Content-Type': type,
    'Content-Disposition': `attachment; filename="${name}"`,
    'Content-Length': buffer.length,
    // Permite que el frontend (otro origen) lea el nombre del archivo
    'Access-Control-Expose-Headers': 'Content-Disposition',
  });
  res.end(buffer);
}
