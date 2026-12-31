import type { FastifyRequest } from "fastify";
import { auth, db } from "./firebase.js";
import { fail } from "./repository.js";

const memberships = new Map<string, { companyId: string; until: number }>();
export const forgetMember = (uid: string) => memberships.delete(uid);

export async function requireEmployer(request: FastifyRequest) {
  const bearer = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  if (!bearer) fail(401, "Authentication required");
  const token = await auth.verifyIdToken(bearer).catch(error => {
    request.log.warn({ code: (error as { code?: string }).code }, "Sign-in token refused");
    return fail(401, "Your session has expired. Please sign in again.");
  });
  let member = memberships.get(token.uid);
  if (!member || member.until < Date.now()) {
    const data = (await db.collection("memberships").doc(token.uid).get()).data();
    if (!data?.companyId || !["OWNER", "ADMIN"].includes(data.role)) fail(403, "This account has no company.");
    memberships.set(token.uid, member = { companyId: data.companyId, until: Date.now() + 600000 });
  }
  return { uid: token.uid, companyId: member.companyId, signedInAt: token.auth_time * 1000 };
}
