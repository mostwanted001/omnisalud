
export interface Branch {
  id: string;
  name: string;
  address: string | null;
  commune: string | null;
  city: string | null;
  phone: string | null;
  isMain: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateBranchDto {
  name: string;
  address?: string | null;
  commune?: string | null;
  city?: string | null;
  phone?: string | null;
}

/** Edición parcial: name no se puede vaciar; el resto acepta null. */
export type UpdateBranchDto = Partial<Omit<CreateBranchDto, 'name'>> & { name?: string };

/**
 * Copia de BRANCH_LIMITS de shared/src/branches.ts.
 * TODO OMNI-46: importar desde shared en vez de duplicar.
 */
export const BRANCH_LIMITS = {
  name: 100,
  address: 200,
  commune: 100,
  city: 100,
  phone: 20,
} as const;