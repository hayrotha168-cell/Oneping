import { z } from 'zod';

export const ROLES = ['owner', 'member'] as const;
export type Role = (typeof ROLES)[number];
export const roleSchema = z.enum(ROLES);

export const AUTH_PROVIDERS = ['google', 'telegram', 'dev'] as const;
export type AuthProvider = (typeof AUTH_PROVIDERS)[number];

/** Invite links stay valid this long and work once. */
export const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;

// GET /api/auth/providers
export interface AuthProviders {
  google: boolean;
  /** Bot username for the Telegram Login Widget, or null when not configured. */
  telegram: string | null;
  /** Local development login (never enabled in production). */
  dev: boolean;
}

// POST /api/auth/dev
export const devLoginSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.email().max(255),
});
export type DevLoginRequest = z.infer<typeof devLoginSchema>;

// GET /api/auth/invites/:token
export interface InviteInfo {
  company_name: string;
  role: Role;
  expires_at: number;
}

export interface Identity {
  provider: AuthProvider;
  /** Email for Google, @username or name for Telegram. */
  label: string;
}

// GET /api/admin/me
export interface Me {
  id: string;
  name: string;
  email: string | null;
  avatar_url: string | null;
  role: Role;
  company: { id: string; name: string };
  identities: Identity[];
}

// PATCH /api/admin/company
export const updateCompanySchema = z.object({ name: z.string().trim().min(1).max(120) });
export type UpdateCompanyRequest = z.infer<typeof updateCompanySchema>;

// GET /api/admin/members
export interface Member {
  id: string;
  name: string;
  email: string | null;
  avatar_url: string | null;
  role: Role;
  identities: Identity[];
  created_at: number;
  last_login_at: number | null;
}
// PATCH /api/admin/members/:id
export const updateMemberSchema = z.object({ role: roleSchema });
export type UpdateMemberRequest = z.infer<typeof updateMemberSchema>;

// GET|POST /api/admin/invites
export const createInviteSchema = z.object({ role: roleSchema.default('member') });
export type CreateInviteRequest = z.input<typeof createInviteSchema>;
export interface Invite {
  id: string;
  role: Role;
  created_at: number;
  expires_at: number;
  created_by_name: string | null;
}
/** Returned once, on creation: the token is not stored. */
export interface CreatedInvite extends Invite {
  url: string;
}
