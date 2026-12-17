/**
 * Sucursales de una clínica: límites y forma de las respuestas de la API.
 * TypeScript puro, sin dependencias. Los límites se usan en los DTOs, en los
 * CHECKs de la base (schema.ts) y en los formularios: cambiarlos exige una
 * migración nueva.
 */

/** Largo máximo (en caracteres) de cada campo de texto */
export const BRANCH_LIMITS = {
  name: 100,
  address: 200,
  commune: 100,
  city: 100,
  phone: 20,
} as const;

/** Máximo de sucursales por solicitud en PUT /members/:userId/branches */
export const MEMBER_BRANCHES_MAX = 100;

/**
 * Sucursal accesible y activa, en su forma mínima: GET /auth/me, login y
 * PUT /members/:userId/branches.
 */
export interface SessionBranch {
  id: string;
  name: string;
  isMain: boolean;
}

/** GET /branches (lista), POST, PATCH, archive y unarchive */
export interface Branch extends SessionBranch {
  address: string | null;
  commune: string | null;
  city: string | null;
  phone: string | null;
  isActive: boolean;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}
