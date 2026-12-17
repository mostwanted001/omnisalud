// Tests unitarios de BranchesService y de los roles de sus rutas. Datos inventados (regla 11).
import {
  BadRequestException, ConflictException, ForbiddenException, NotFoundException,
} from '@nestjs/common';
import type { AuthUser, Role } from '../auth/auth.types';
import { ROLES } from '../auth/decorators';
import { makeFakeDb, type Rows } from '../test-utils/fake-db.util-spec';
import { BranchesController } from './branches.controller';
import { BranchesService } from './branches.service';
import { MemberBranchesController } from './member-branches.controller';

const CLINIC_A = 'c11a0000-0000-4000-8000-00000000000a';
const ADMIN = 'a0a00000-0000-4000-8000-000000000001';
const MEMBER = 'a0a00000-0000-4000-8000-000000000002';
const MAIN = 'bbbb0000-0000-4000-8000-000000000001';
const NORTH = 'bbbb0000-0000-4000-8000-000000000002';
const DATE = '2026-12-16T12:00:00.000Z';
const ctx = (role: Role = 'admin'): AuthUser => ({ clinicId: CLINIC_A, userId: ADMIN, role });

/** Fila en el orden de branchColumns */
const row = (id: string, over: { isMain?: boolean; isActive?: boolean } = {}): unknown[] => [
  id, 'Sucursal', null, null, null, null, over.isMain ?? false, over.isActive ?? true, DATE, DATE,
];

function build(results: Rows[]) {
  const fake = makeFakeDb(results);
  return { service: new BranchesService(fake.db), ...fake };
}

describe('BranchesService', () => {
  describe('list', () => {
    it('admin: todas las activas de la clínica, sin clinic_id en la respuesta', async () => {
      const { service, queries } = build([[row(MAIN, { isMain: true }), row(NORTH)]]);
      const res = await service.list(ctx(), false);
      expect(res.map((b) => b.id)).toEqual([MAIN, NORTH]);
      expect(res[0]).not.toHaveProperty('clinicId');
      expect(queries[0].sql).not.toContain('member_branches');
      expect(queries[0].sql).toContain('order by "branches"."is_main" desc, "branches"."name" asc');
      expect(queries[0].params).toEqual([CLINIC_A, true]);
    });

    it('otro rol: solo activas asignadas a él', async () => {
      const { service, queries } = build([[]]);
      await expect(service.list(ctx('dentist'), false)).resolves.toEqual([]);
      expect(queries[0].sql).toContain('"member_branches"."user_id" = $3');
      expect(queries[0].params).toEqual([CLINIC_A, true, ADMIN]);
    });

    it('all=true: admin incluye archivadas', async () => {
      const { service, queries } = build([[row(NORTH, { isActive: false })]]);
      await service.list(ctx(), true);
      expect(queries[0].params).toEqual([CLINIC_A]); // sin filtro de is_active
    });

    it.each(['dentist', 'assistant', 'reception'] as const)(
      'all=true con rol %s → 403 sin tocar la BD', async (role) => {
        const { service, withClinic } = build([]);
        await expect(service.list(ctx(role), true)).rejects.toBeInstanceOf(ForbiddenException);
        expect(withClinic).not.toHaveBeenCalled();
      },
    );
  });

  it('create: la clínica sale del ctx; is_main e is_active quedan en su valor por defecto', async () => {
    const { service, queries } = build([[row(NORTH)]]);
    await service.create(ctx(), { name: 'Norte', phone: null });
    expect(queries[0].sql).toMatch(
      /values \(default, \$1, \$2, default, default, default, \$3, default, default, default, default\)/,
    );
    expect(queries[0].params).toEqual([CLINIC_A, 'Norte', null]);
  });

  describe('update', () => {
    it('solo envía lo presente; null vacía', async () => {
      const { service, queries } = build([[row(NORTH)]]);
      await service.update(ctx(), NORTH, { address: null, city: 'Ñuñoa' });
      expect(queries[0].sql).toMatch(/^update "branches" set "address" = \$1, "city" = \$2 where/);
      expect(queries[0].params).toEqual([null, 'Ñuñoa', NORTH, CLINIC_A]);
    });

    it('vacío → 400 sin tocar la BD', async () => {
      const { service, withClinic } = build([]);
      await expect(service.update(ctx(), NORTH, {})).rejects.toBeInstanceOf(BadRequestException);
      expect(withClinic).not.toHaveBeenCalled();
    });

    it('otra clínica o inexistente → 404', async () => {
      const { service } = build([[]]);
      await expect(service.update(ctx(), NORTH, { name: 'X' })).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('setActive', () => {
    it('archiva una sucursal no principal', async () => {
      const { service, writes } = build([[row(NORTH)], [row(NORTH, { isActive: false })]]);
      await expect(service.setActive(ctx(), NORTH, false)).resolves.toMatchObject({ isActive: false });
      expect(writes()).toHaveLength(1);
      expect(writes()[0].params).toEqual([false, NORTH, CLINIC_A, true]);
    });

    it('archivar la principal → 409 sin escribir', async () => {
      const { service, writes } = build([[row(MAIN, { isMain: true })]]);
      const err = await service.setActive(ctx(), MAIN, false).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect((err as ConflictException).message).toBe('La sucursal principal no se puede archivar');
      expect(writes()).toEqual([]);
    });

    it.each([false, true])('idempotente: ya está en isActive=%s → la devuelve igual', async (isActive) => {
      const { service } = build([[row(NORTH, { isActive })], [], [row(NORTH, { isActive })]]);
      await expect(service.setActive(ctx(), NORTH, isActive)).resolves.toMatchObject({ id: NORTH, isActive });
    });

    it('desarchivar la principal (ya activa) no es un conflicto', async () => {
      const main = row(MAIN, { isMain: true });
      const { service } = build([[main], [], [main]]);
      await expect(service.setActive(ctx(), MAIN, true)).resolves.toMatchObject({ id: MAIN });
    });

    it.each([false, true])('otra clínica o inexistente (isActive=%s) → 404', async (isActive) => {
      const { service, writes } = build([[]]);
      await expect(service.setActive(ctx(), NORTH, isActive)).rejects.toBeInstanceOf(NotFoundException);
      expect(writes()).toEqual([]);
    });
  });

  describe('setMemberBranches', () => {
    it('bloquea al miembro, valida, reemplaza y devuelve las activas asignadas', async () => {
      const { service, queries, withClinic } = build([
        [[MEMBER]], [[MAIN], [NORTH]], [], [], [[MAIN, 'Casa matriz', true], [NORTH, 'Norte', false]],
      ]);
      const res = await service.setMemberBranches(ctx(), MEMBER, [MAIN, NORTH]);

      expect(res).toEqual([
        { id: MAIN, name: 'Casa matriz', isMain: true },
        { id: NORTH, name: 'Norte', isMain: false },
      ]);
      expect(withClinic).toHaveBeenCalledTimes(1); // una sola transacción
      const [lock, valid, del, ins, list] = queries;
      expect(lock.sql).toMatch(/from "clinic_members" .* for no key update$/);
      expect(lock.params).toEqual([CLINIC_A, MEMBER]);
      expect(valid.params).toEqual([CLINIC_A, true, MAIN, NORTH]); // solo activas de la clínica
      expect(del.sql).toMatch(/^delete from "member_branches"/);
      expect(del.sql).toContain('"member_branches"."branch_id" not in ($3, $4)');
      expect(ins.sql).toMatch(/^insert into "member_branches" .* on conflict do nothing$/);
      expect(ins.params).toEqual([CLINIC_A, MEMBER, MAIN, CLINIC_A, MEMBER, NORTH]);
      // El listado es del miembro editado, no del admin que hace la solicitud
      expect(list.params).toEqual([CLINIC_A, true, MEMBER]);
    });

    it('conserva las asignaciones a archivadas: solo borra las de sucursales activas', async () => {
      const { service, queries } = build([[[MEMBER]], [[MAIN]], [], [], []]);
      await service.setMemberBranches(ctx(), MEMBER, [MAIN]);
      expect(queries[2].sql).toContain(
        'EXISTS ( SELECT 1 FROM "branches" ' +
        'WHERE "branches"."clinic_id" = "member_branches"."clinic_id" ' +
        'AND "branches"."id" = "member_branches"."branch_id" AND "branches"."is_active" )',
      );
    });

    it('[] quita todas las activas, sin INSERT', async () => {
      const { service, queries, writes } = build([[[MEMBER]], [], []]);
      await expect(service.setMemberBranches(ctx(), MEMBER, [])).resolves.toEqual([]);
      expect(writes().map((q) => q.sql.split(' ')[0])).toEqual(['delete']);
      expect(writes()[0].sql).not.toContain('not in');
      expect(queries).toHaveLength(3);
    });

    it('miembro inexistente o de otra clínica → 404 sin escribir', async () => {
      const { service, queries, writes } = build([[]]);
      await expect(service.setMemberBranches(ctx(), MEMBER, [MAIN])).rejects.toBeInstanceOf(NotFoundException);
      expect(queries).toHaveLength(1);
      expect(writes()).toEqual([]);
    });

    it('una sucursal inexistente, ajena o archivada → 404 sin cambios parciales', async () => {
      const { service, writes } = build([[[MEMBER]], [[MAIN]]]); // NORTH no aparece
      await expect(service.setMemberBranches(ctx(), MEMBER, [MAIN, NORTH]))
        .rejects.toBeInstanceOf(NotFoundException);
      expect(writes()).toEqual([]);
    });
  });
});

describe('Roles de las rutas', () => {
  const rolesOf = (controller: { prototype: object }, method: string): unknown => {
    const handler = Object.getOwnPropertyDescriptor(controller.prototype, method)?.value as object;
    return Reflect.getMetadata(ROLES, handler) ?? Reflect.getMetadata(ROLES, controller);
  };

  it.each(['create', 'update', 'archive', 'unarchive'])('branches.%s → solo admin', (method) => {
    expect(rolesOf(BranchesController, method)).toEqual(['admin']);
  });

  it('branches.list → cualquier rol', () => {
    expect(rolesOf(BranchesController, 'list')).toBeUndefined();
  });

  it('members.setBranches → solo admin', () => {
    expect(rolesOf(MemberBranchesController, 'setBranches')).toEqual(['admin']);
  });
});
