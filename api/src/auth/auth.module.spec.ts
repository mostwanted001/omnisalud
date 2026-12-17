// Comprueba que Nest resuelve las dependencias entre AuthModule y BranchesModule.
// Sin base ni archivos de entorno: DatabaseService es un stub y la config es inventada.
import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { BranchAccessService } from '../branches/branch-access.service';
import { BranchesModule } from '../branches/branches.module';
import { BranchesService } from '../branches/branches.service';
import { DatabaseService } from '../db/database.service';
import { AuthModule } from './auth.module';
import { AuthService } from './auth.service';

@Global()
@Module({
  providers: [{ provide: DatabaseService, useValue: {} }],
  exports: [DatabaseService],
})
class FakeDatabaseModule {}

it('AuthModule y BranchesModule se instancian y comparten BranchAccessService', async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        load: [() => ({ JWT_SECRET: 'clave-inventada-solo-para-tests', JWT_TTL_SECONDS: 60 })],
      }),
      FakeDatabaseModule,
      AuthModule,
      BranchesModule,
    ],
  }).compile();

  expect(moduleRef.get(AuthService, { strict: false })).toBeInstanceOf(AuthService);
  expect(moduleRef.get(BranchesService, { strict: false })).toBeInstanceOf(BranchesService);
  expect(moduleRef.select(BranchesModule).get(BranchAccessService)).toBeInstanceOf(BranchAccessService);
  await moduleRef.close();
});
