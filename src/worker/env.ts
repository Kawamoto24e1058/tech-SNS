import type { DB } from "./db";

export type SessionUser = { id: string; email: string; name: string; role: "admin" | "approver" };
export type SessionInfo = { idHash: string; createdAt: number };
export type DeviceInfo = { id: string; name: string; trusted: boolean };

export type AppEnv = {
  Bindings: Env;
  Variables: {
    db: DB;
    user?: SessionUser;
    session?: SessionInfo;
    device?: DeviceInfo;
  };
};
