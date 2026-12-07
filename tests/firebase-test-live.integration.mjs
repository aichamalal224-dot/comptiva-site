import { randomUUID } from "node:crypto";
import { firestoreDocumentRequest } from "../cloudflare-firebase.mjs";

const projectId = process.env.FIREBASE_PROJECT_ID;
const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_COMPTIVA_TEST;
if (projectId !== "comptiva-test" || !serviceAccountJson) {
  throw new Error("Identifiants réels du projet Firebase TEST absents ou projet incorrect.");
}

const env = {
  FIREBASE_PROJECT_ID: projectId,
  FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson
};
const documentPath = "comptivaIntegrationChecks/" + randomUUID();
const marker = randomUUID();
let created = false;

try {
  await firestoreDocumentRequest(env, documentPath, {
    method: "PATCH",
    body: { fields: { probe: { stringValue: marker } } },
    updateMask: ["probe"]
  });
  created = true;

  const document = await firestoreDocumentRequest(env, documentPath, { method: "GET" });
  if (!document || !document.fields || !document.fields.probe ||
      document.fields.probe.stringValue !== marker) {
    throw new Error("La lecture Firestore TEST ne correspond pas à l'écriture.");
  }

  console.log("Firebase TEST réel : authentification Google, écriture et lecture Firestore confirmées.");
} catch (error) {
  console.error("Diagnostic Firebase TEST :", error.status || "n/a", error.code || "UNKNOWN",
    error.reason || error.message || "Erreur sans détail.");
  throw error;
} finally {
  if (created) {
    await firestoreDocumentRequest(env, documentPath, { method: "DELETE" });
    console.log("Document temporaire d'intégration supprimé.");
  }
}
