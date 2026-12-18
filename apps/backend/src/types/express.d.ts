import type { AuthUser } from '@erp/shared-types';

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      device?: {
        id: string;
        code: string;
        name: string;
        branchId: string;
        tokenVersion: number;
      };
      correlationId?: string;
    }
  }
}

export {};
