// Validación de DTOs con el MISMO ValidationPipe global de la app. Datos inventados.
import { BadRequestException, type ArgumentMetadata } from '@nestjs/common';
import { createValidationPipe } from '../../app.setup';
import { CreatePatientDto } from './create-patient.dto';
import { ListPatientsQueryDto } from './list-patients-query.dto';
import { UpdatePatientDto } from './update-patient.dto';

const pipe = createValidationPipe();
const body = (metatype: ArgumentMetadata['metatype']): ArgumentMetadata => ({ type: 'body', metatype });
const query: ArgumentMetadata = { type: 'query', metatype: ListPatientsQueryDto };

const createDto = (v: object) => pipe.transform(v, body(CreatePatientDto)) as Promise<CreatePatientDto>;
const updateDto = (v: object) => pipe.transform(v, body(UpdatePatientDto)) as Promise<UpdatePatientDto>;
const listQuery = (v: object) => pipe.transform(v, query) as Promise<ListPatientsQueryDto>;

const valid = {
  documentType: 'rut',
  documentNumber: '12.345.678-5',
  firstName: '  Paciente ',
  lastName: ' De Prueba ',
};

describe('CreatePatientDto', () => {
  it('acepta el mínimo y normaliza RUT, trims, email y celular', async () => {
    const dto = await createDto({
      ...valid,
      email: '  Paciente.Prueba@Ejemplo.CL ',
      mobilePhone: '9 1234 5678',
      socialName: '   ',
      birthDate: '1990-05-17',
    });
    expect(dto).toBeInstanceOf(CreatePatientDto);
    expect(dto).toMatchObject({
      documentNumber: '12345678-5',
      firstName: 'Paciente',
      lastName: 'De Prueba',
      email: 'paciente.prueba@ejemplo.cl',
      mobilePhone: '+56912345678',
      socialName: null,
      birthDate: '1990-05-17',
    });
  });

  it('pasaporte: mayúsculas, sin validación de RUT', async () => {
    const dto = await createDto({ ...valid, documentType: 'pasaporte', documentNumber: ' ab123456 ' });
    expect(dto.documentNumber).toBe('AB123456');
  });

  it.each([
    ['RUT con DV incorrecto', { documentNumber: '12.345.678-9' }],
    ['tipo de documento desconocido', { documentType: 'dni' }],
    ['sin documentNumber', { documentNumber: undefined }],
    ['firstName vacío tras trim', { firstName: '   ' }],
    ['lastName null', { lastName: null }],
    ['firstName de 101 caracteres', { firstName: 'a'.repeat(101) }],
    ['notes de 1001 caracteres', { notes: 'n'.repeat(1001) }],
    ['address de 201 caracteres', { address: 'x'.repeat(201) }],
    ['email inválido', { email: 'no-es-email' }],
    ['celular fijo chileno', { mobilePhone: '+56221234567' }],
    ['phone con letras', { phone: 'llamar tarde' }],
    ['birthDate futura', { birthDate: '2999-01-01' }],
    ['birthDate anterior a 1900', { birthDate: '1899-12-31' }],
    ['birthDate inexistente', { birthDate: '2023-02-29' }],
    ['birthDate con hora', { birthDate: '1990-05-17T00:00:00Z' }],
    ['sex fuera del enum', { sex: 'otro' }],
    ['insurance fuera del enum', { insurance: 'capredena' }],
    ['firstName no string', { firstName: 123 }],
  ])('400: %s', async (_label, patch) => {
    await expect(createDto({ ...valid, ...patch })).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    'clinicId', 'createdBy', 'internalNumber', 'isActive', 'id', 'createdAt', 'updatedAt',
  ])('400 si el body trae %s (lo pone la API)', async (key) => {
    await expect(createDto({ ...valid, [key]: 'x' })).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('UpdatePatientDto', () => {
  it('acepta cambios parciales y null para vaciar opcionales', async () => {
    const dto = await updateDto({ lastName: ' Nuevo ', socialName: null, notes: '' });
    expect(dto).toMatchObject({ lastName: 'Nuevo', socialName: null, notes: null });
    expect(dto.firstName).toBeUndefined();
  });

  it('documento: tipo y número juntos, con la misma validación', async () => {
    const dto = await updateDto({ documentType: 'rut', documentNumber: '10.000.013-k' });
    expect(dto.documentNumber).toBe('10000013-K');
    await expect(updateDto({ documentNumber: '12345678-5' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(updateDto({ documentType: 'rut' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(updateDto({ documentType: 'rut', documentNumber: '12345678-0' }))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    ['firstName null', { firstName: null }],
    ['documentType null', { documentType: null, documentNumber: '12345678-5' }],
    ['isActive (solo por archive/unarchive)', { isActive: false }],
    ['internalNumber', { internalNumber: 7 }],
    ['clinicId', { clinicId: '22222222-2222-4222-8222-222222222222' }],
  ])('400: %s', async (_label, v) => {
    await expect(updateDto(v)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('ListPatientsQueryDto', () => {
  it('valores por defecto', async () => {
    const q = await listQuery({});
    expect(q).toMatchObject({ page: 1, limit: 20, archived: false });
    expect(q.q).toBeUndefined();
  });

  it('convierte los textos de la query', async () => {
    const q = await listQuery({ q: '  pérez ', page: '3', limit: '50', archived: 'true' });
    expect(q).toMatchObject({ q: 'pérez', page: 3, limit: 50, archived: true });
  });

  it.each([
    ['limit 0', { limit: '0' }],
    ['limit 51', { limit: '51' }],
    ['page 0', { page: '0' }],
    ['page no entero', { page: '1.5' }],
    ['page texto', { page: 'abc' }],
    ['archived distinto de true/false', { archived: 'yes' }],
    ['q de 101 caracteres', { q: 'a'.repeat(101) }],
    ['q repetido (array)', { q: ['a', 'b'] }],
    ['parámetro desconocido', { clinicId: 'x' }],
  ])('400: %s', async (_label, v) => {
    await expect(listQuery(v)).rejects.toBeInstanceOf(BadRequestException);
  });
});
