// Validación de DTOs con el MISMO ValidationPipe global de la app. Datos inventados.
import { BadRequestException, type ArgumentMetadata, type Type } from '@nestjs/common';
import { BRANCH_LIMITS, MEMBER_BRANCHES_MAX } from '../../../../shared/src/branches';
import { createValidationPipe } from '../../app.setup';
import { CreateBranchDto } from './create-branch.dto';
import { ListBranchesQueryDto } from './list-branches-query.dto';
import { SetMemberBranchesDto } from './set-member-branches.dto';
import { UpdateBranchDto } from './update-branch.dto';

const pipe = createValidationPipe();
const parse = <T>(metatype: Type<T>, v: object, type: ArgumentMetadata['type'] = 'body') =>
  pipe.transform(v, { type, metatype }) as Promise<T>;

const OPTIONALS = ['address', 'commune', 'city', 'phone'] as const;
const uuid = (n: number) => `bbbb0000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('CreateBranchDto', () => {
  it('acepta solo name, con trim', async () => {
    await expect(parse(CreateBranchDto, { name: '  Norte ' })).resolves.toMatchObject({ name: 'Norte' });
  });

  it.each([
    ['sin name', {}],
    ['name null', { name: null }],
    ['name vacío tras trim', { name: '   ' }],
    ['phone con letras', { name: 'Norte', phone: 'llamar tarde' }],
  ])('400: %s', async (_label, v) => {
    await expect(parse(CreateBranchDto, v)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe.each([
  ['CreateBranchDto', CreateBranchDto],
  ['UpdateBranchDto', UpdateBranchDto],
] as [string, Type<CreateBranchDto | UpdateBranchDto>][])('%s (reglas comunes)', (_name, dto) => {
  it.each(OPTIONALS)('%s acepta null y "" queda en null', async (key) => {
    await expect(parse(dto, { name: 'Norte', [key]: null })).resolves.toMatchObject({ [key]: null });
    await expect(parse(dto, { name: 'Norte', [key]: ' ' })).resolves.toMatchObject({ [key]: null });
  });

  it.each(['isMain', 'isActive', 'clinicId', 'id', 'createdAt', 'updatedAt'])(
    '400 si el body trae %s', async (key) => {
      await expect(parse(dto, { name: 'Norte', [key]: true })).rejects.toBeInstanceOf(BadRequestException);
    },
  );

  it.each(Object.entries(BRANCH_LIMITS))('400 si %s supera %i caracteres', async (key, max) => {
    const value = '1'.repeat(max); // dígitos: también es un teléfono con formato válido
    await expect(parse(dto, { name: 'Norte', [key]: value })).resolves.toMatchObject({ [key]: value });
    await expect(parse(dto, { name: 'Norte', [key]: `${value}1` })).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each(['name', 'address', 'commune', 'city'] as const)('%s: el máximo se cuenta en code points', async (key) => {
    const exact = '😀'.repeat(BRANCH_LIMITS[key]);
    await expect(parse(dto, { name: 'Norte', [key]: exact })).resolves.toMatchObject({ [key]: exact });
    // Corazón + selector de variación: 2 code points cada uno
    const hearts = String.fromCodePoint(0x2764, 0xfe0f).repeat(BRANCH_LIMITS[key]);
    await expect(parse(dto, { name: 'Norte', [key]: hearts })).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each(Object.keys(BRANCH_LIMITS))('400 si %s trae caracteres de control', async (key) => {
    for (const c of ['\u0000', '\n', '\t', '\u007F']) {
      await expect(parse(dto, { name: 'Norte', [key]: `22345${c}678` })).rejects.toBeInstanceOf(BadRequestException);
    }
  });
});

describe('UpdateBranchDto', () => {
  it('name puede omitirse, pero no ser null ni vacío', async () => {
    await expect(parse(UpdateBranchDto, { city: 'Talca' })).resolves.toMatchObject({ city: 'Talca' });
    await expect(parse(UpdateBranchDto, { name: null })).rejects.toBeInstanceOf(BadRequestException);
    await expect(parse(UpdateBranchDto, { name: ' ' })).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('ListBranchesQueryDto', () => {
  it.each([[{}, false], [{ all: 'false' }, false], [{ all: 'true' }, true]])('%j → all=%s', async (v, all) => {
    await expect(parse(ListBranchesQueryDto, v, 'query')).resolves.toMatchObject({ all });
  });

  it.each([[{ all: '1' }], [{ all: '' }], [{ clinicId: 'x' }]])('400: %j', async (v) => {
    await expect(parse(ListBranchesQueryDto, v, 'query')).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('SetMemberBranchesDto', () => {
  it('acepta [] y hasta el máximo; normaliza a minúsculas', async () => {
    await expect(parse(SetMemberBranchesDto, { branchIds: [] })).resolves.toMatchObject({ branchIds: [] });
    const max = Array.from({ length: MEMBER_BRANCHES_MAX }, (_, i) => uuid(i));
    await expect(parse(SetMemberBranchesDto, { branchIds: max })).resolves.toMatchObject({ branchIds: max });
    await expect(parse(SetMemberBranchesDto, { branchIds: [uuid(1).toUpperCase()] }))
      .resolves.toMatchObject({ branchIds: [uuid(1)] });
  });

  it.each([
    ['sin branchIds', {}],
    ['null', { branchIds: null }],
    ['no arreglo', { branchIds: uuid(1) }],
    ['id que no es UUID', { branchIds: [uuid(1), 'x'] }],
    ['elemento no string', { branchIds: [1] }],
    ['duplicados', { branchIds: [uuid(1), uuid(1)] }],
    ['duplicados con distinta capitalización', { branchIds: [uuid(1), uuid(1).toUpperCase()] }],
    ['más del máximo', { branchIds: Array.from({ length: MEMBER_BRANCHES_MAX + 1 }, (_, i) => uuid(i)) }],
    ['campo extra', { branchIds: [], clinicId: uuid(1) }],
  ])('400: %s', async (_label, v) => {
    await expect(parse(SetMemberBranchesDto, v)).rejects.toBeInstanceOf(BadRequestException);
  });
});
