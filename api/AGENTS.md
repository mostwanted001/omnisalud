# AGENTS.md (api/)

Las reglas de seguridad, el stack, los comandos y la definición de terminado están en el
`CLAUDE.md` de la raíz del repositorio. Ese archivo manda; este solo describe `api/`.

## Estructura

- `src/main.ts`: crea la app, llama a `configureApp()` y escucha en `PORT`.
- `src/app.setup.ts`: `configureApp()`, configuración global compartida por `main.ts` y los
  tests e2e: middleware `x-request-id`, filtro global de excepciones y `ValidationPipe`.
- `src/app.module.ts`: módulo raíz. Registra los guards globales en orden explícito:
  `ThrottlerGuard` → `JwtAuthGuard` → `RolesGuard`.
- `src/config/env.ts`: validación de variables de entorno con zod.
- `src/db/`: `schema.ts` (tablas, enums y políticas RLS), `DatabaseService`
  (`withClinic` para datos de clínica; `withoutClinic` solo para funciones `auth_*`),
  `DatabaseModule` (global).
- `src/auth/`: login, JWT, guards y decoradores (`@Public()`, `@Roles()`, `@CurrentUser()`).
  Tipos en `auth.types.ts`. `JwtAuthGuard` toma el rol vigente de la BD (`auth_membership`),
  no del token.
- `src/common/`: filtro global de excepciones y middleware de id de correlación.
- `src/health/`: `GET /health` (público).
- `drizzle/`: migraciones SQL. Una migración aplicada no se edita.
- `scripts/seed-dev.mjs`: datos de prueba inventados para dev.

## Tests

- Unitarios junto al código (`src/**/*.spec.ts`), con dependencias mockeadas: `npm run test`.
- E2E en `test/` (`npm run test:e2e`): necesitan Postgres de Docker, migraciones aplicadas y seed.
- Cubre con tests enfocados el comportamiento que cambias; el aislamiento entre clínicas
  siempre lleva e2e.

## NestJS

- La versión de NestJS de este proyecto (12) puede ser más nueva que la que conoces:
  ante dudas, revisa la documentación oficial o el código en `node_modules`.
- El proyecto es CommonJS; los paquetes de Nest se cargan vía `require(esm)` (Node 20.19+ / 22.12+).
- Validación de entrada con class-validator y DTOs (ver reglas en el `CLAUDE.md` raíz).
- Antes de agregar una dependencia, revisa si Nest ya tiene un paquete oficial y justifícala.
