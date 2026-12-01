import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { AiService } from './services/ai.service';
import { EvaluationStoreService } from './services/evaluation-store.service';
import { ExcelReportService } from './services/excel-report.service';
import { GeminiService } from './services/gemini.service';
import { LocalLlmService } from './services/local-llm.service';
import { PageCrawlerService } from './services/page-crawler.service';
import { NvidiaService } from './services/nvidia.service';
import { PdfReportService } from './services/pdf-report.service';
import { RedesignService } from './services/redesign.service';
import { UsabilityAgentService } from './services/usability-agent.service';
import { UsabilityAgentController } from './usability-agent.controller';

@Module({
  imports: [
    // Límite de evaluaciones por IP; solo se aplica a POST /evaluations (ver el controlador)
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: Number(process.env.USABILITY_RATE_LIMIT ?? 5) }]),
  ],
  controllers: [UsabilityAgentController],
  providers: [
    PageCrawlerService, GeminiService, NvidiaService, LocalLlmService, AiService, ExcelReportService, PdfReportService, EvaluationStoreService,
    RedesignService, UsabilityAgentService,
  ],
  exports: [UsabilityAgentService],
})
export class UsabilityAgentModule {}
