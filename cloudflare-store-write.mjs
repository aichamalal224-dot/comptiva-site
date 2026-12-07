/**
 * First write-side COMPTIVA operation migrated to the isolated Worker.
 * Seller presence is store-authorized and updates only the authenticated
 * seller's own membership document. No UID is accepted from request data.
 */
import { firestoreDocumentRequest } from "./cloudflare-firebase.mjs";

function jsonBody(request) {
  return request.json().catch(() => null);
}

export function createComptivaStoreWriteOperations(
  patchDocument = firestoreDocumentRequest,
  clock = () => new Date()
) {
  return Object.freeze({
    "seller-presence": Object.freeze({
      action: "store:read",
      execute: async ({ request, env, orgId, access }) => {
        if (!access || access.role !== "seller" ||
            typeof access.uid !== "string" ||
            !access.member || access.member.uid !== access.uid) {
          const error = new Error("Seul le vendeur authentifié peut modifier sa présence.");
          error.code = "permission-denied";
          throw error;
        }
        const body = await jsonBody(request);
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).length !== 1 || typeof body.online !== "boolean") {
          const error = new Error("Informations de présence invalides.");
          error.code = "invalid-argument";
          throw error;
        }
        const now = clock();
        if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
          throw new Error("Horloge serveur indisponible.");
        }
        await patchDocument(env, "organizations/" + orgId + "/members/" + access.uid, {
          method: "PATCH",
          updateMask: ["online", "lastSeenAt"],
          body: {
            fields: {
              online: { booleanValue: body.online },
              lastSeenAt: { timestampValue: now.toISOString() }
            }
          }
        });
        return { ok: true, online: body.online };
      }
    })
  });
}
