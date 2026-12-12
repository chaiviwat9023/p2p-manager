export type UserRole = 'owner' | 'staff';

export type UserStatus = 'active' | 'inactive';

export interface AuthUser {
  id: number;
  email: string;
  display_name: string;
  role: UserRole;
  status: UserStatus;
}

export interface UserRecord extends AuthUser {
  created_at: string;
  updated_at: string;
}

export interface Env {
  DB: D1Database;
  R2: R2Bucket;
  ASSETS: Fetcher;
  CF_ACCESS_TEAM_DOMAIN: string;
  CF_ACCESS_AUD: string;
  ENVIRONMENT: string;
  DEV_AUTH_BYPASS_EMAIL?: string;
}

export interface AppVariables {
  currentUser: AuthUser;
}

export interface AppEnv {
  Bindings: Env;
  Variables: AppVariables;
}
