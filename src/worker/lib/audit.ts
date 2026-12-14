import type { DB } from "../db";
import { schema } from "../db";

export async function audit(
  db: DB,
  actorUserId: string | null,
  action: string,
  targetId?: string | null,
  detail?: Record<string, unknown>,
) {
  await db.insert(schema.auditLogs).values({
    id: crypto.randomUUID(),
    actorUserId,
    action,
    targetId: targetId ?? null,
    detail: detail ? JSON.stringify(detail) : null,
  });
}
