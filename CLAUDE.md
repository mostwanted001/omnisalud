# OmniSalud

SaaS de gestión para clínicas dentales en Chile. Compite con Dentalink con una interfaz más moderna y simple para el dentista y la asistente. Maneja **datos de salud** (datos sensibles bajo la Ley 21.719 y la Ley 20.584): la seguridad no es opcional.

Idioma del proyecto: español (comentarios, mensajes de commit, textos de UI y respuestas a Alexis). Identificadores de código en inglés.

## Equipo

- **Alexis** (humano): frontend web y móvil, y la decisión final en todo.
- **tech-lead** (agente): diseño, revisión y reglas de seguridad. No escribe código.
- **backend-dev** (agente): implementa en `api/` y `shared/`.
- **qa** (agente): tests, especialmente de aislamiento entre clínicas.

Nadie hace `git commit` ni `git push` salvo Alexis.

Reglas de trabajo para Claude y todos los agentes:

- Nunca reportes una tarea como terminada si `npx tsc --noEmit` (en el paquete que tocaste, p. ej. `api/`) muestra errores.
- Nunca reviertas archivos con `git checkout`, `git restore` ni `git reset`: si algo quedó mal, corrígelo editando y explícalo.
- Ningún agente modifica CLAUDE.md ni .claude/agents/: solo Alexis.

## Stack

| Parte | Tecnología |
|---|---|
| API | NestJS 12 (CommonJS), TypeScript 6 estricto |
| Base de datos | PostgreSQL 17 en Docker (dev) |
| ORM y migraciones | Drizzle ORM + drizzle-kit |
| Auth | argon2id, JWT HS256, guards globales |
| Validación | class-validator con `ValidationPipe` global (`whitelist` + `forbidNonWhitelisted`); zod para variables de entorno |
| Web (recepción y admin) | Angular 22 (standalone, signals, zoneless) |
| App (solo dentista: agenda y ficha) | React Native + Expo (Expo Router) |
| Compartido | `shared/`: TypeScript puro, sin Angular ni React |

## Estructura

```
omnisalud/
├── api/              NestJS
│   ├── src/db/       schema.ts, database.service.ts (withClinic)
│   ├── src/auth/     login, JWT, guards, decoradores
│   ├── drizzle/      migraciones SQL (NUNCA editar una ya aplicada)
│   └── scripts/      seed-dev.mjs
├── web/              Angular 22
├── mobile/           Expo
├── shared/           tipos y validaciones compartidas
├── db/init/          00_roles.sh (crea omnisalud_app)
└── docker-compose.yml
```

## Comandos

```bash
# Base de datos (desde la raíz)
docker compose up -d
docker compose stop db

# API (desde api/)
npm run start:dev
npx drizzle-kit generate --name=<nombre>            # migración desde schema.ts
npx drizzle-kit generate --custom --name=<nombre>   # migración SQL a mano
npx drizzle-kit migrate
node scripts/seed-dev.mjs                          # admin@demo.cl / Demo2026!
npm run test
npm run test:e2e
```

## Reglas de seguridad (obligatorias)

1. **Multi-clínica con RLS.** Toda tabla con datos de una clínica lleva `clinic_id uuid NOT NULL` y una política `pgPolicy` para `omnisalud_app` con `using` **y** `withCheck` = `clinic_id = app_clinic_id()`.
2. **Una sola puerta.** Todo acceso a datos clínicos pasa por `DatabaseService.withClinic(ctx, fn)`. `withoutClinic` es solo para llamar funciones `auth_*`. Nunca exponer el pool ni `db` directamente.
3. **Dos roles de base.** La API se conecta como `omnisalud_app` (sin `BYPASSRLS`, sin `DELETE` por defecto). Las migraciones corren como `omnisalud_owner`. La API nunca recibe credenciales del dueño.
4. **Mínimo privilegio.** `DELETE` solo se concede tabla por tabla y con justificación. Fichas clínicas, notas y pagos no se borran: se anulan o se marcan.
5. **FKs entre tablas de clínica:** usar FKs compuestas `(clinic_id, x_id)` para que una fila no pueda apuntar a datos de otra clínica.
6. **Funciones `SECURITY DEFINER`:** siempre con `SET search_path = public, pg_temp`, `REVOKE ALL ... FROM PUBLIC` y `GRANT EXECUTE` solo a `omnisalud_app`.
7. **Cerrado por defecto.** Toda ruta exige JWT salvo las marcadas con `@Public()`. Usar `@Roles(...)` cuando corresponda.
8. **DTOs siempre**, con límites de largo (`@MaxLength`) en todo string.
9. **Errores sin detalles internos.** Nunca devolver mensajes de Postgres, stack traces ni si un email existe. Nunca loguear contraseñas, tokens, ni contenido clínico.
10. **Migraciones:** revisar el SQL generado antes de aplicarlo. Una migración aplicada en cualquier ambiente no se edita: se crea una nueva.
11. **Datos de prod nunca en dev/qa.** Datos de prueba inventados o anonimizados.
12. **Secretos** solo en `.env` (ignorado por git). Mantener `.env.example` actualizado sin valores.

## Definición de terminado (backend)

- [ ] Esquema con `clinic_id`, RLS y FKs compuestas
- [ ] Migración revisada y aplicada
- [ ] DTOs con validación y límites
- [ ] Rutas protegidas y roles definidos
- [ ] Tests unitarios del servicio
- [ ] Test e2e de aislamiento: un usuario de la clínica A no puede leer, crear ni modificar datos de la clínica B
- [ ] Toda tabla nueva suma sus casos a `api/test/isolated/rls-check.cjs` (`npm run test:rls` pasa)
- [ ] `.env.example` actualizado si hay variables nuevas

## Ambientes

`APP_ENV` = `dev` | `qa` | `prod`. Mismo código, distinta configuración. Por ahora solo existe dev.
