// Tests unitarios de BranchAccessService. Datos inventados (regla 11).
import { NotFoundException } from '@nestjs/common';
import type { AuthUser, Role } from '../auth/auth.types';
import { makeFakeDb, type Rows } from '../test-utils/fake-db.util-spec';
import { BranchAccessService } from './branch-access.service';

const CLINIC_A = 'c11a0000-0000-4000-8000-00000000000a';
const USER_A = 'a0a00000-0000-4000-8000-000000000001';
const BRANCH = 'bbbb0000-0000-4000-8000-000000000001';
const ctx = (role: Role): AuthUser => ({ clinicId: CLINIC_A, userId: USER_A, role });

function build(results: Rows[]) {
  const fake = makeFakeDb(results);
  return { service: new BranchAccessService(fake.db), ...fake };
}

describe('BranchAccessService', () => {
  describe('assertBranchAccess', () => {
    it('admin: basta con que sea de su clínica y esté activa, sin mirar asignaciones', async () => {
      const { service, queries, withClinic } = build([[[BRANCH]]]);
      await expect(service.assertBranchAccess(ctx('admin'), BRANCH)).resolves.toBeUndefined();

      expect(withClinic).toHaveBeenCalledWith(ctx('admin'), expect.any(Function));
      expect(queries[0].sql).toContain('"branches"."clinic_id" = $2');
      expect(queries[0].sql).toContain('"branches"."is_active" = $3');
      expect(queries[0].sql).not.toContain('member_branches');
      expect(queries[0].params.slice(0, 3)).toEqual([BRANCH, CLINIC_A, true]);
    });

    it.each(['dentist', 'assistant', 'reception'] as const)(
      '%s: exige además una asignación propia en la misma clínica', async (role) => {
        const { service, queries } = build([[[BRANCH]]]);
        await service.assertBranchAccess(ctx(role), BRANCH);

        expect(queries[0].sql).toContain('"branches"."is_active" = $3');
        expect(queries[0].sql).toContain(
          'EXISTS ( SELECT 1 FROM "member_branches" ' +
          'WHERE "member_branches"."clinic_id" = "branches"."clinic_id" ' +
          'AND "member_branches"."branch_id" = "branches"."id" ' +
          'AND "member_branches"."user_id" = $4 )',
        );
        expect(queries[0].params.slice(0, 4)).toEqual([BRANCH, CLINIC_A, true, USER_A]);
      },
    );

    it.each(['admin', 'dentist'] as const)(
      '%s sin acceso (otra clínica, archivada, no asignada o inexistente) → 404', async (role) => {
        const { service } = build([[]]);
        await expect(service.assertBranchAccess(ctx(role), BRANCH))
          .rejects.toBeInstanceOf(NotFoundException);
      },
    );

    it('con tx usa esa transacción y no abre otra', async () => {
      const { service, tx, withClinic, queries } = build([[[BRANCH]], []]);
      await service.assertBranchAccess(ctx('dentist'), BRANCH, tx);
      await expect(service.assertBranchAccess(ctx('dentist'), BRANCH, tx))
        .rejects.toBeInstanceOf(NotFoundException);
      expect(withClinic).not.toHaveBeenCalled();
      expect(queries).toHaveLength(2);
    });
  });

  it('listForSession: forma mínima, principal primero y luego nombre', async () => {
    const { service, tx, queries } = build([[[BRANCH, 'Casa matriz', true]]]);
    await expect(service.listForSession(tx, ctx('reception')))
      .resolves.toEqual([{ id: BRANCH, name: 'Casa matriz', isMain: true }]);
    expect(queries[0].sql).toContain('"member_branches"."user_id" = $3');
    expect(queries[0].sql).toMatch(
      /order by "branches"\."is_main" desc, "branches"\."name" asc, "branches"\."id" asc$/,
    );
  });
});
