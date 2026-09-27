import { Module } from '@nestjs/common';
import { UsabilityAgentModule } from './usability-agent/usability-agent.module';

@Module({ imports: [UsabilityAgentModule] })
export class AppModule {}
