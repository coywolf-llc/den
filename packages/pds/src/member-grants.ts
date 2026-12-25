import { generateRandomToken } from "@coywolf/den-oauth-provider";
import { base64url } from "jose";
import { bindMember, getAccountDO, type MemberEnv } from "./account-routing";

/** Trusted callback state held by the client Worker. Never accept a browser's choice of member or key. */
export interface PendingMemberGrant {
	code: string;
	clientId: string;
	redirectUri: string;
	verifier: string;
	dpopJkt: string;
}

async function digest(value: string) {
	return base64url.encode(
		new Uint8Array(
			await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
		),
	);
}

function opaque(value: string) {
	return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

/**
 * Private Worker call after verifying the callback and before spending the code.
 * Persist the returned secret privately before exchange. If this fails or the
 * response is lost, abandon the code. Never expose this operation as a route.
 */
export async function registerMemberGrant(
	env: MemberEnv,
	pending: PendingMemberGrant,
): Promise<string | null> {
	const { code, clientId, redirectUri, verifier, dpopJkt } = pending;
	if (
		!opaque(code) ||
		!opaque(dpopJkt) ||
		typeof verifier !== "string" ||
		!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
		!clientId ||
		!redirectUri
	)
		return null;
	const bound = await bindMember(env);
	const receipt = generateRandomToken();
	const ok = await getAccountDO(bound).registerGrant(
		bound.DID,
		bound.PDS_HOSTNAME,
		{
			clientId,
			code,
			redirectUri,
			challenge: await digest(verifier),
			dpopJkt,
			grantId: await digest(receipt),
		},
	);
	return ok ? receipt : null;
}

/**
 * Private Worker call for a single approval, including any rotated successor.
 * "absent" makes no assertion about other grants or the validity of the receipt.
 */
export async function retireMemberGrant(
	env: MemberEnv,
	clientId: string,
	receipt: string,
) {
	if (!opaque(receipt) || !clientId) return "absent" as const;
	const bound = await bindMember(env);
	return getAccountDO(bound).retireGrant(
		bound.DID,
		bound.PDS_HOSTNAME,
		clientId,
		await digest(receipt),
	);
}
