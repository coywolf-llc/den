import { createExecutionContext } from "cloudflare:test";
import {
	ATProtoOAuthProvider,
	generateAuthCode,
	generateRandomToken,
	type OAuthStorage,
} from "@coywolf/den-oauth-provider";
import {
	SignJWT,
	base64url,
	calculateJwkThumbprint,
	exportJWK,
	generateKeyPair,
} from "jose";
import { expect } from "vitest";
import {
	fetchMember,
	memberObjectId,
	registerMemberGrant,
	retireMemberGrant,
} from "../src/index";
import { env } from "./helpers";
import { slots } from "./fixtures/pds-worker/members";

export const member = slots(env).find(
	(row) => row.MEMBER.id === "owner-grants",
)!;
export const clientId = "https://client.invalid/metadata.json";
export const redirectUri = "https://client.invalid/return";
export const account = (row = member) =>
	row.ACCOUNT.get(memberObjectId(row, row.MEMBER.id));
export const retire = (receipt: string, row = member) =>
	retireMemberGrant(row, clientId, receipt);
export type Tokens = {
	access_token: string;
	refresh_token: string;
	den_grant_expires_at_ms?: number;
	expires_in: number;
};

export async function identity() {
	const pair = await generateKeyPair("ES256");
	const jwk = await exportJWK(pair.publicKey);
	return { pair, jwk, dpopJkt: await calculateJwkThumbprint(jwk) };
}

// Start with one approved code. Use the real issuer and DPoP proofs from here.
export async function approval(
	row = member,
	user = identity(),
	scope = "atproto",
	approvedClient = clientId,
) {
	const clientId = approvedClient;
	const { pair, jwk, dpopJkt } = await user;
	const code = generateAuthCode(),
		verifier = generateRandomToken();
	const pending = { code, clientId, redirectUri, verifier, dpopJkt };
	const issuer = "https://" + row.PDS_HOSTNAME;
	const htu = issuer + "/oauth/token";
	const codeChallenge = base64url.encode(
		new Uint8Array(
			await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
		),
	);
	const stub = account(row);
	using state = await stub.authStore();
	await state.saveClient(clientId, {
		clientId,
		clientName: "Synthetic client",
		redirectUris: [redirectUri],
		tokenEndpointAuthMethod: "none",
		cachedAt: Date.now(),
	});
	await state.saveAuthCode(code, {
		clientId,
		redirectUri,
		codeChallenge,
		codeChallengeMethod: "S256",
		scope,
		sub: row.DID,
		expiresAt: Date.now() + 300000,
	});
	async function register() {
		const receipt = await registerMemberGrant(row, pending);
		expect(typeof receipt).toBe("string");
		return receipt!;
	}
	async function request(prior?: Tokens) {
		const proof = await new SignJWT({ htm: "POST", htu })
			.setIssuedAt()
			.setJti(crypto.randomUUID())
			.setProtectedHeader({ typ: "dpop+jwt", alg: "ES256", jwk })
			.sign(pair.privateKey);
		const body = prior
			? {
					grant_type: "refresh_token",
					client_id: clientId,
					refresh_token: prior.refresh_token,
				}
			: {
					grant_type: "authorization_code",
					client_id: clientId,
					code,
					code_verifier: verifier,
					redirect_uri: redirectUri,
				};
		return new Request(htu, {
			method: "POST",
			headers: { "Content-Type": "application/json", DPoP: proof },
			body: JSON.stringify(body),
		});
	}
	const send = async (prior?: Tokens) =>
		fetchMember(await request(prior), row, createExecutionContext());
	async function exchange(prior?: Tokens) {
		const response = await send(prior);
		expect(response.status).toBe(200);
		return response.json<Tokens>();
	}
	// Deterministically interleave an independent private RPC at the last
	// write, after the real provider has verified the proof and previous grant.
	async function interrupt(receipt: string, prior?: Tokens) {
		using live = await stub.authStore();
		let commits = 0;
		const storage = new Proxy(live as OAuthStorage, {
			get(target, key) {
				if (key === "commitGrant")
					return async (
						...args: Parameters<NonNullable<OAuthStorage["commitGrant"]>>
					) => {
						commits++;
						expect(await retire(receipt, row)).toBe(
							prior ? "tokens" : "pending",
						);
						return live.commitGrant(...args);
					};
				return (...args: unknown[]) =>
					Reflect.apply(Reflect.get(target, key), target, args);
			},
		});
		const provider = new ATProtoOAuthProvider({
			storage,
			issuer,
			dpopRequired: true,
		});
		const res = await provider.handleToken(await request(prior));
		expect(commits).toBe(1);
		expect(res.status).toBe(400);
		expect((await res.json<{ error: string }>()).error).toBe("invalid_grant");
	}
	async function resource(
		tokens: Tokens,
		path: string,
		target = row,
		body?: object,
		proxy?: string,
		raw?: { data: BodyInit; type: string; headers?: Record<string, string> },
	) {
		const url = "https://" + target.PDS_HOSTNAME + path;
		const method = body || raw ? "POST" : "GET";
		const ath = base64url.encode(
			new Uint8Array(
				await crypto.subtle.digest(
					"SHA-256",
					new TextEncoder().encode(tokens.access_token),
				),
			),
		);
		const proof = await new SignJWT({
			htm: method,
			htu: url.split("?")[0],
			ath,
		})
			.setIssuedAt()
			.setJti(crypto.randomUUID())
			.setProtectedHeader({ typ: "dpop+jwt", alg: "ES256", jwk })
			.sign(pair.privateKey);
		return fetchMember(
			new Request(url, {
				method,
				body: raw?.data ?? (body && JSON.stringify(body)),
				headers: {
					...raw?.headers,
					...(proxy && { "atproto-proxy": proxy }),
					...(body && { "Content-Type": "application/json" }),
					...(raw && { "Content-Type": raw.type }),
					Authorization: "DPoP " + tokens.access_token,
					DPoP: proof,
				},
			}),
			target,
			createExecutionContext(),
		);
	}
	const userinfo = (tokens: Tokens) => resource(tokens, "/oauth/userinfo");
	return {
		pending,
		register,
		send,
		exchange,
		interrupt,
		userinfo,
		request,
		resource,
	};
}
