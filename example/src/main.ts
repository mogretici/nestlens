import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { NestLensLogger } from 'nestlens';
import { AppModule } from './app.module';
import { redisUrl } from './redis/redis-url';

const PORT = Number(process.env.PORT ?? 3000);

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });

  const config = new DocumentBuilder()
    .setTitle('NestLens Example API')
    .setDescription('The NestLens example API description')
    .setVersion('1.0')
    .addTag('users')
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api', app, document);

  // Use NestLensLogger to capture all logs
  app.useLogger(app.get(NestLensLogger));
  app.enableShutdownHooks();

  await app.listen(PORT);
  console.log(`Application running on http://localhost:${PORT}`);
  console.log(`Swagger documentation: http://localhost:${PORT}/api`);
  console.log(`NestLens dashboard: http://localhost:${PORT}/nestlens`);
  console.log(
    redisUrl()
      ? 'Redis: REDIS_URL is set, so BullMQ jobs and Redis commands are recorded.'
      : 'Redis: REDIS_URL is not set, so the job and redis watchers stay waiting. ' +
          'Start Redis and run with REDIS_URL=redis://127.0.0.1:6379 to record them.',
  );
}

bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
