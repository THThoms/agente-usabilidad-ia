import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Res, UsePipes, ValidationPipe } from '@nestjs/common';
import type { Response } from 'express';
import { EvaluateUrlDto } from './dto/evaluate-url.dto';
import { ExcelReportService } from './services/excel-report.service';
import { UsabilityAgentService } from './services/usability-agent.service';

@Controller('usability-agent')
export class UsabilityAgentController {
  constructor(
    private readonly agent: UsabilityAgentService,
    private readonly excel: ExcelReportService,
  ) {}

  /** Ejecuta la evaluación completa de una URL y devuelve el informe en JSON. */
  @Post('evaluations')
  @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
  evaluate(@Body() dto: EvaluateUrlDto) {
    return this.agent.evaluate(dto.url);
  }

  @Get('evaluations')
  list() {
    return this.agent.list();
  }

  @Get('evaluations/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.agent.get(id).report;
  }

  /** Descarga el Excel con las evaluaciones hechas. */
  @Get('evaluations/:id/excel')
  async excelFile(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { report, desktopScreenshot, mobileScreenshot } = this.agent.get(id);
    const buffer = await this.excel.build(report, desktopScreenshot, mobileScreenshot);
    const host = safeName(new URL(report.finalUrl).hostname);
    const date = new Date(report.createdAt).toLocaleDateString('en-CA'); // AAAA-MM-DD, zona horaria del servidor
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="Evaluacion_Usabilidad_${host}_${date}.xlsx"`,
      'Content-Length': buffer.length,
      // Permite que el frontend (otro origen) lea el nombre del archivo
      'Access-Control-Expose-Headers': 'Content-Disposition',
    });
    res.end(buffer);
  }

  @Get('evaluations/:id/screenshot/:device')
  screenshot(@Param('id', ParseUUIDPipe) id: string, @Param('device') device: string, @Res() res: Response) {
    const e = this.agent.get(id);
    res.set('Content-Type', 'image/jpeg');
    res.end(device === 'mobile' ? e.mobileScreenshot : e.desktopScreenshot);
  }
}

function safeName(s: string) {
  return s.replace(/[^a-z0-9.-]/gi, '_');
}
