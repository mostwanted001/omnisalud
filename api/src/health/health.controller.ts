import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService } from '../db/database.service';
import { Public } from '../auth/decorators';

@Public() // monitoreo sin token; no expone datos de clínicas

@Controller('health')
export class HealthController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  async check() {
    try {
      await this.db.ping();
      return { status: 'ok', db: 'ok' };
    } catch {
      // Sin detalles del error: no le contamos a nadie cómo es nuestra infraestructura
      throw new ServiceUnavailableException({ status: 'error', db: 'down' });
    }
  }
}