/**
 * Citas (e2e) contra omnisalud_test, siempre a través de la API (OMNI-32).
 * Correr con: npm run test:e2e:isolated
 *
 * - La conexión del dueño (fixtures.ts) solo prepara y limpia estado, y lee filas para
 *   comparar (también el historial de estados, que la app no puede leer).
 * - Todo request pasa por send(): revisa que la respuesta no traiga clinicId/createdBy, ids de
 *   clínica ni detalles internos.
 * - Throttler: 100 requests/min por handler, IP e instancia de la app → cada describe levanta
 *   su propia app y parte sin citas.
 * - Al terminar deja en A y B los datos que necesita rls-check.cjs (KEEP_FIXTURES=1).
 */
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { App } from 'supertest/types';
import type { Appointment } from '../../../shared/src/appointments';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import {
  CLINIC_A, CLINIC_B, MAIN_A, MAIN_B, USERS, type FixtureUser,
  deleteTestBranches, readAppointmentRows, resetAppointments, resetPatients, resetScheduling, restoreFixtureState,
  seedAppointmentSample, seedSchedulingSample, setMembershipActive,
} from './fixtures';

type Method = 'get' | 'post' | 'patch' | 'delete';
type Body = Record<string, unknown>;

const { aAdmin, aReception, aRoleChange: aAssistant, aDentist1: D1, aDentist2: D2, bAdmin, bDentist } = USERS;
/** UUID válido que no existe en ninguna tabla */
const GHOST = '9f1c2b3a-4d5e-4f60-8a7b-0c1d2e3f4a5b';

let app: INestApplication<App>;
/** Datos fijos de la suite: sillones de Casa matriz y pacientes, por clínica */
let chair1: string;
let chair2: string;
let chairB: string;
let patient: string;
let patientB: string;

function useApp(): void {
  beforeAll(async () => {
    await resetScheduling();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<INestApplication<App>>({ logger: false });
    configureApp(app);
    await app.init();
    chair1 = (await ok(aAdmin, 'get', `/branches/${MAIN_A.id}/chairs`))[0].id;
    chair2 = (await ok(aAdmin, 'post', `/branches/${MAIN_A.id}/chairs`, { name: 'Sillón 2' })).id;
    chairB = (await ok(bAdmin, 'get', `/branches/${MAIN_B.id}/chairs`))[0].id;
    patient = await newPatient(aAdmin);
    patientB = await newPatient(bAdmin);
  });
  afterAll(async () => {
    await app?.close();
    await deleteTestBranches();
    await restoreFixtureState();
  });
}

afterAll(async () => {
  await resetScheduling();
  await resetPatients();
  await seedSchedulingSample();
  await seedAppointmentSample();
});

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([k, v]) => [k, ...keysOf(v)]);
}

async function send(u: FixtureUser | null, method: Method, path: string, body?: Body): Promise<request.Response> {
  let r = request(app.getHttpServer())[method](path);
  if (u) {
    const token = app.get(JwtService).sign({ sub: u.id, cid: u.clinicId, role: u.role });
    r = r.set('Authorization', `Bearer ${token}`);
  }
  const res = await (body === undefined ? r : r.send(body));
  expect(keysOf(res.body).filter((k) => /^(clinicId|clinic_id|createdBy|created_by)$/.test(k))).toEqual([]);
  // El 400 de forbidNonWhitelisted repite el nombre de la propiedad que envió el cliente
  const text = JSON.stringify(res.body ?? '').replace(/property \w+ should not exist/g, '');
  expect(text).not.toContain(CLINIC_A.id);
  expect(text).not.toContain(CLINIC_B.id);
  expect(text).not.toMatch(/postgres|\brelation\b|violates|\bconstraint\b|failed query|select |appointments_|sin_traslape/i);
  return res;
}

/** Exige el status y devuelve el cuerpo */
async function hit(status: number, u: FixtureUser, method: Method, path: string, body?: Body): Promise<any> {
  const res = await send(u, method, path, body);
  const at = `${u.role} ${method} ${path.slice(0, 120)}`;
  expect({ at, status: res.status, message: res.status === status ? null : res.body })
    .toEqual({ at, status, message: null });
  return res.body;
}
const ok = (u: FixtureUser, method: Method, path: string, body?: Body) =>
  hit(method === 'post' ? 201 : 200, u, method, path, body);

// ---------------------------------------------------------------------------
// Datos
// ---------------------------------------------------------------------------

let seq = 0;
const newPatient = async (u: FixtureUser): Promise<string> => (await ok(u, 'post', '/patients', {
  documentType: 'pasaporte', documentNumber: `QACITA${Date.now().toString(36)}${++seq}`, firstName: 'QA', lastName: 'Cita',
})).id;

/** Hora del lunes 2 de marzo de 2026 en Santiago (UTC-3) */
const at = (time: string, day = '02') => `2026-03-${day}T${time}:00-03:00`;
const iso = (time: string, day?: string) => new Date(at(time, day)).toISOString();
const slot = (from: string, to: string, day?: string): Body => ({ startsAt: at(from, day), endsAt: at(to, day) });

const appointment = (over: Body = {}): Body => ({
  branchId: MAIN_A.id, patientId: patient, professionalId: D1.id, chairId: chair1, ...slot('10:00', '10:30'),
  channel: 'phone', ...over,
});
const book = (over: Body = {}, u: FixtureUser = aReception): Promise<Appointment> =>
  ok(u, 'post', '/appointments', appointment(over));
const statusPath = (id: string) => `/appointments/${id}/status`;
const listPath = (over: Record<string, string> = {}) =>
  `/appointments?${new URLSearchParams({ branchId: MAIN_A.id, from: '2026-03-02', to: '2026-03-08', ...over }).toString()}`;
const idsOf = (list: { id: string }[]) => list.map((x) => x.id);
const statusesOf = (all: request.Response[]) => all.map((r) => r.status).sort((x, y) => x - y);

async function expectUnchanged(clinicId: string, fn: () => Promise<unknown>) {
  const before = await readAppointmentRows(clinicId);
  await fn();
  expect(await readAppointmentRows(clinicId)).toEqual(before);
}
/** Historial de una cita como [de, a, motivo, canal, autor], en orden */
const historyOf = async (id: string) =>
  (await readAppointmentRows(CLINIC_A.id)).appointment_status_history
    .filter((h) => h.appointment_id === id)
    .map((h) => [h.from_status, h.to_status, h.cancellation_reason, h.channel, h.changed_by]);

// ---------------------------------------------------------------------------

describe('Citas (e2e) - agendar y listar', () => {
  useApp();
  beforeEach(resetAppointments);

  it('crea en scheduled, con la forma exacta del contrato, y registra el estado inicial', async () => {
    const created = await book({ notes: ' Trae radiografía\nllamar antes ' });
    expect(created).toEqual({
      id: expect.any(String), branchId: MAIN_A.id,
      patient: { id: patient, firstName: 'QA', lastName: 'Cita', socialName: null },
      professional: { id: D1.id, fullName: D1.fullName },
      chairId: chair1, startsAt: iso('10:00'), endsAt: iso('10:30'), status: 'scheduled', cancellationReason: null,
      channel: 'phone', notes: 'Trae radiografía\nllamar antes',
      createdAt: expect.any(String), updatedAt: expect.any(String),
    });
    expect(await ok(aAssistant, 'get', listPath())).toEqual([created]);
    expect(await historyOf(created.id)).toEqual([[null, 'scheduled', null, 'phone', aReception.id]]);
  });

  it('se puede agendar fuera del horario y sobre un bloqueo', async () => {
    await ok(aAdmin, 'post', '/schedule-blocks', { branchId: MAIN_A.id, reason: 'QA', ...slot('10:00', '11:00') });
    await book(); // D1 no tiene horarios
  });

  it('sin chairId: usa el único sillón activo; con varios → 400', async () => {
    await hit(400, aReception, 'post', '/appointments', appointment({ chairId: undefined }));
    await ok(aAdmin, 'patch', `/branches/${MAIN_A.id}/chairs/${chair2}/archive`);
    try {
      expect((await book({ chairId: undefined })).chairId).toBe(chair1);
      await hit(404, aReception, 'post', '/appointments', appointment({ chairId: chair2, ...slot('12:00', '13:00') }));
    } finally {
      await ok(aAdmin, 'patch', `/branches/${MAIN_A.id}/chairs/${chair2}/unarchive`);
    }
  });

  it('list: por días locales, en orden, con filtros; incluye las canceladas', async () => {
    const late = await book({ ...slot('23:30', '23:50') }); // 3 de marzo en UTC
    const early = await book({ professionalId: D2.id, chairId: chair2 });
    const next = await book({ ...slot('09:00', '10:00', '03') });
    await ok(aReception, 'patch', statusPath(early.id), { status: 'cancelled', cancellationReason: 'patient' });
    const list = async (over?: Record<string, string>) => idsOf(await ok(aReception, 'get', listPath(over)));
    expect(await list()).toEqual([early.id, late.id, next.id]);
    expect(await list({ to: '2026-03-02' })).toEqual([early.id, late.id]);
    expect(await list({ professionalId: D2.id })).toEqual([early.id]);
    expect(await list({ chairId: chair1 })).toEqual([late.id, next.id]);
    await hit(400, aReception, 'get', listPath({ to: '2026-04-02' }));
    await hit(400, aReception, 'get', listPath({ from: '2026-03-09' }));
  });

  it('paciente archivado → 409; profesional que ya no atiende o que no lo es → 404', async () => {
    const archived = await newPatient(aAdmin);
    await ok(aAdmin, 'patch', `/patients/${archived}/archive`);
    await hit(409, aReception, 'post', '/appointments', appointment({ patientId: archived }));
    await hit(404, aReception, 'post', '/appointments', appointment({ professionalId: aAssistant.id }));
    await setMembershipActive(D2.id, false);
    await hit(404, aReception, 'post', '/appointments', appointment({ professionalId: D2.id }));
    await restoreFixtureState();
  });
});

describe('Citas (e2e) - traslape', () => {
  useApp();
  beforeEach(resetAppointments);

  it('mismo profesional o mismo sillón → 409; contiguas o con ambos distintos, no', async () => {
    await book();
    const busy = async (over: Body, message: string) => {
      const body = await hit(409, aReception, 'post', '/appointments', appointment(over));
      expect(body.message).toBe(`${message} ya tiene una cita en ese horario`);
    };
    await busy({ chairId: chair2, ...slot('10:15', '10:45') }, 'El profesional');
    await busy({ professionalId: D2.id, ...slot('09:00', '12:00') }, 'El sillón');
    await book({ ...slot('10:30', '11:00') });
    await book({ ...slot('09:30', '10:00') });
    await book({ professionalId: D2.id, chairId: chair2 });
  });

  it('el profesional tampoco puede estar en otra sucursal a la misma hora', async () => {
    const branch = await ok(aAdmin, 'post', '/branches', { name: 'QA Otra' });
    const [chair] = await ok(aAdmin, 'get', `/branches/${branch.id}/chairs`);
    await book({ professionalId: aAdmin.id });
    const elsewhere = appointment({ branchId: branch.id, professionalId: aAdmin.id, chairId: chair.id });
    await hit(409, aAdmin, 'post', '/appointments', elsewhere);
    await ok(aAdmin, 'post', '/appointments', { ...elsewhere, ...slot('11:00', '12:00') });
    // El sillón es de otra sucursal, y recepción no tiene acceso a la nueva
    await hit(404, aAdmin, 'post', '/appointments', { ...elsewhere, chairId: chair1 });
    await hit(404, aReception, 'post', '/appointments', { ...elsewhere, ...slot('13:00', '14:00') });
  });

  it('mover revalida: ocupado → 409 sin cambios; libre → 200, también sobre sí misma', async () => {
    const first = await book();
    const second = await book({ ...slot('11:00', '11:30') });
    await expectUnchanged(CLINIC_A.id, () =>
      hit(409, aReception, 'patch', `/appointments/${second.id}`, slot('10:15', '10:45')));
    expect(await ok(aReception, 'patch', `/appointments/${first.id}`, slot('10:10', '10:40')))
      .toMatchObject({ startsAt: iso('10:10'), endsAt: iso('10:40'), chairId: chair1 });
    expect(await ok(aReception, 'patch', `/appointments/${second.id}`, {
      ...slot('10:15', '10:45'), professionalId: D2.id, chairId: chair2,
    })).toMatchObject({ professional: { id: D2.id, fullName: D2.fullName }, chairId: chair2 });
    await hit(400, aReception, 'patch', `/appointments/${first.id}`, { endsAt: at('10:00') });
    await hit(400, aReception, 'patch', `/appointments/${first.id}`, {});
  });

  it('cancelar libera la hora; reactivar revalida; una cancelada no se mueve', async () => {
    const first = await book();
    const cancel = { status: 'cancelled', cancellationReason: 'rescheduled' };
    expect(await ok(aReception, 'patch', statusPath(first.id), cancel)).toMatchObject(cancel);
    await hit(409, aReception, 'patch', `/appointments/${first.id}`, slot('15:00', '15:30'));
    const second = await book();
    await hit(409, aReception, 'patch', statusPath(first.id), { status: 'scheduled' });
    await ok(aReception, 'patch', statusPath(second.id), { status: 'cancelled', cancellationReason: 'clinic' });
    expect(await ok(aReception, 'patch', statusPath(first.id), { status: 'scheduled' }))
      .toMatchObject({ status: 'scheduled', cancellationReason: null });
  });

  it('simultáneas: una gana y el resto 409, nunca 500', async () => {
    const attempts = await Promise.all(Array.from({ length: 8 }, (_, i) =>
      send(aReception, 'post', '/appointments', appointment(i % 2 ? {} : { professionalId: D2.id }))));
    expect(statusesOf(attempts)).toEqual([201, 409, 409, 409, 409, 409, 409, 409]);

    // Dos citas que se mueven a la vez al mismo hueco, mientras otra cambia de estado
    const a = await book({ ...slot('15:00', '15:30') });
    const b = await book({ ...slot('16:00', '16:30') });
    const moves = await Promise.all([
      send(aReception, 'patch', `/appointments/${a.id}`, slot('17:00', '17:30')),
      send(aReception, 'patch', `/appointments/${b.id}`, slot('17:00', '17:30')),
      send(aReception, 'patch', statusPath(a.id), { status: 'confirmed' }),
    ]);
    expect(statusesOf(moves.slice(0, 2))).toEqual([200, 409]);
    expect(moves[2].status).toBe(200);
  });
});

describe('Citas (e2e) - estados e historial', () => {
  useApp();
  beforeEach(resetAppointments);

  it('cada cambio queda registrado con autor, de→a, motivo y canal; repetir no escribe', async () => {
    const { id } = await book();
    await ok(aReception, 'patch', statusPath(id), { status: 'notified', channel: 'whatsapp' });
    await ok(aReception, 'patch', statusPath(id), { status: 'notified', channel: 'whatsapp' });
    await ok(D1, 'patch', statusPath(id), { status: 'in_progress' });
    await ok(aAdmin, 'patch', statusPath(id), { status: 'cancelled', cancellationReason: 'patient', channel: 'email' });
    await ok(aAdmin, 'patch', statusPath(id), { status: 'cancelled', cancellationReason: 'clinic' });
    await ok(aAdmin, 'patch', `/appointments/${id}`, { notes: 'No cambia el estado' });
    expect(await historyOf(id)).toEqual([
      [null, 'scheduled', null, 'phone', aReception.id],
      ['scheduled', 'notified', null, 'whatsapp', aReception.id],
      ['notified', 'in_progress', null, 'whatsapp', D1.id],
      ['in_progress', 'cancelled', 'patient', 'email', aAdmin.id],
      ['cancelled', 'cancelled', 'clinic', 'email', aAdmin.id],
    ]);
  });

  it('cancelar sin motivo, o motivo sin cancelar → 400', async () => {
    const { id } = await book();
    await expectUnchanged(CLINIC_A.id, async () => {
      await hit(400, aReception, 'patch', statusPath(id), { status: 'cancelled' });
      await hit(400, aReception, 'patch', statusPath(id), { status: 'completed', cancellationReason: 'clinic' });
    });
  });

  it('no hay forma de borrar una cita', async () => {
    const { id } = await book();
    await hit(404, aAdmin, 'delete', `/appointments/${id}`);
  });
});

describe('Citas (e2e) - roles y aislamiento', () => {
  useApp();
  beforeEach(resetAppointments);

  const writesOn = (id: string): [Method, string, Body][] => [
    ['patch', `/appointments/${id}`, slot('18:00', '18:30')],
    ['patch', statusPath(id), { status: 'confirmed' }],
  ];

  it('sin token → 401; assistant ve pero no escribe (403)', async () => {
    const { id } = await book();
    await expectUnchanged(CLINIC_A.id, async () => {
      for (const [method, path, body] of [...writesOn(id), ['post', '/appointments', appointment(slot('18:00', '18:30'))] as const]) {
        expect((await send(null, method, path, body)).status).toBe(401);
        await hit(403, aAssistant, method, path, body);
      }
      expect((await send(null, 'get', listPath())).status).toBe(401);
    });
    expect(idsOf(await ok(aAssistant, 'get', listPath()))).toEqual([id]);
  });

  it('dentist: crea, mueve y cancela las suyas; las de otro las ve, pero 403 al escribir', async () => {
    const own = await book({}, D1);
    await ok(D1, 'patch', `/appointments/${own.id}`, slot('10:30', '11:00'));
    const other = await book({ professionalId: D2.id, chairId: chair2 });
    expect(idsOf(await ok(D1, 'get', listPath()))).toEqual([other.id, own.id]);
    await expectUnchanged(CLINIC_A.id, async () => {
      for (const [method, path, body] of writesOn(other.id)) await hit(403, D1, method, path, body);
      await hit(403, D1, 'post', '/appointments', appointment({ professionalId: D2.id, ...slot('18:00', '18:30') }));
      await hit(403, D1, 'patch', `/appointments/${own.id}`, { professionalId: D2.id });
    });
    await ok(D1, 'patch', statusPath(own.id), { status: 'cancelled', cancellationReason: 'clinic' });
  });

  it('sucursal sin asignar: ni ver ni escribir (404)', async () => {
    const branch = await ok(aAdmin, 'post', '/branches', { name: 'QA Sin acceso' });
    const { id } = await ok(aAdmin, 'post', '/appointments',
      appointment({ branchId: branch.id, professionalId: aAdmin.id, chairId: undefined }));
    await hit(404, aReception, 'get', listPath({ branchId: branch.id }));
    for (const [method, path, body] of writesOn(id)) await hit(404, aReception, method, path, body);
  });

  it('la clínica B no ve ni toca las citas de A (404), y viceversa', async () => {
    const { id } = await book();
    const ofB = await ok(bAdmin, 'post', '/appointments',
      { ...appointment(), branchId: MAIN_B.id, patientId: patientB, professionalId: bDentist.id, chairId: chairB });
    await expectUnchanged(CLINIC_A.id, async () => {
      await hit(404, bAdmin, 'get', listPath());
      for (const [method, path, body] of writesOn(id)) await hit(404, bAdmin, method, path, body);
      expect(await ok(bAdmin, 'get', listPath({ branchId: MAIN_B.id, professionalId: D1.id }))).toEqual([]);
    });
    await expectUnchanged(CLINIC_B.id, async () => {
      for (const [method, path, body] of writesOn(ofB.id)) await hit(404, aAdmin, method, path, body);
    });
  });

  it('paciente, profesional, sillón o sucursal de otra clínica: 404 igual que uno inexistente', async () => {
    const { id } = await book();
    await expectUnchanged(CLINIC_A.id, async () => {
      for (const [key, foreign] of [
        ['branchId', MAIN_B.id], ['patientId', patientB], ['professionalId', bDentist.id], ['chairId', chairB],
      ]) {
        const free = slot('18:00', '18:30');
        const real = await hit(404, aAdmin, 'post', '/appointments', appointment({ ...free, [key]: foreign }));
        const ghost = await hit(404, aAdmin, 'post', '/appointments', appointment({ ...free, [key]: GHOST }));
        expect(real.message).toBe(ghost.message);
      }
      await hit(404, aAdmin, 'patch', `/appointments/${id}`, { professionalId: bDentist.id });
      await hit(404, aAdmin, 'patch', `/appointments/${id}`, { chairId: chairB });
      await hit(400, aAdmin, 'patch', `/appointments/${id}`, { patientId: patientB });
      await hit(400, aAdmin, 'post', '/appointments', appointment({ ...slot('18:00', '18:30'), clinicId: CLINIC_B.id }));
    });
  });
});
