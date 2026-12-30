import type { MemberEnv, PDSEnv } from "../../../src/index";
import { AccountDurableObject, memberObjectId } from "../../../src/index";

export function slots(bindings: PDSEnv): MemberEnv[] {
	const runtime = bindings as PDSEnv & {
		TEST_MEMBERS: string;
		MEMBERS: PDSEnv["ACCOUNT"];
	};
	const rows: MemberEnv[] = JSON.parse(runtime.TEST_MEMBERS);
	return rows.map((row) => ({ ...row, ACCOUNT: runtime.MEMBERS }));
}

export class MemberTest extends AccountDurableObject {
	constructor(ctx: DurableObjectState, runtime: PDSEnv) {
		const rows = slots(runtime);
		const isolated = rows.map(evidenceMember);
		const reviewed = rows.map(reviewMember);
		const matches = [
			...rows,
			...rows.map(grantMember),
			...isolated,
			...isolated.map(destination),
			...reviewed,
			...reviewed.map(destination),
		].filter((row) => ctx.id.equals(memberObjectId(row, row.MEMBER.id)));
		if (matches.length !== 1) throw new Error("Expected one directory member");
		super(ctx, matches[0]!);
	}
}

export function grantMember(source: MemberEnv): MemberEnv {
	const id = "fixed-" + source.MEMBER.id;
	const host = `${id}.invalid` as const;
	return {
		...source,
		MEMBER: { ...source.MEMBER, id },
		PDS_HOSTNAME: host,
		HANDLE: host,
		DID: `did:web:${host}`,
		OAUTH_MAX_GRANT_SECONDS: source.MEMBER.id === "owner-grants" ? 3600 : 10800,
	};
}

// A second local storage object for a migration of the same synthetic DID.
export function destination(source: MemberEnv): MemberEnv {
	return {
		...source,
		MEMBER: { ...source.MEMBER, id: "transfer-" + source.MEMBER.id },
	};
}

// Other test files can write to the default slots in this same worker.
export function evidenceMember(source: MemberEnv): MemberEnv {
	return {
		...source,
		MEMBER: { ...source.MEMBER, id: "evidence-" + source.MEMBER.id },
	};
}

// Objects for the independent review of the transfer repairs. The evidence
// objects above keep their own state.
export function reviewMember(source: MemberEnv): MemberEnv {
	return {
		...source,
		MEMBER: { ...source.MEMBER, id: "review-" + source.MEMBER.id },
	};
}
