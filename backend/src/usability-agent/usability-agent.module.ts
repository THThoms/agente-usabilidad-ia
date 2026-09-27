import { Module } from '@nestjs/common';
import { ExcelReportService } from './services/excel-report.service';
import { GeminiService } from './services/gemini.service';
import { PageCrawlerService } from './services/page-crawler.service';
import { UsabilityAgentService } from './services/usability-agent.service';
import { UsabilityAgentController } from './usability-agent.controller';

@Module({
  controllers: [UsabilityAgentController],
  providers: [PageCrawlerService, GeminiService, ExcelReportService, UsabilityAgentService],
  exports: [UsabilityAgentService],
})
export class UsabilityAgentModule {}
