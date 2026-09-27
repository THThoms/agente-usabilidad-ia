import 'dotenv/config'; // debe ir primero: los servicios leen process.env al cargarse
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks(); // cierra Chromium y la base de datos al detener el servidor
  app.enableCors({ origin: process.env.FRONTEND_ORIGIN || 'http://localhost:5180' });
  const port = Number(process.env.PORT || 3100);
  await app.listen(port);
  console.log(`Backend escuchando en http://localhost:${port}`);
}
bootstrap();
