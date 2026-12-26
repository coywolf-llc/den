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
		const matches = [...rows, ...rows.map(destination)].filter((row) =>
			ctx.id.equals(memberObjectId(row, row.MEMBER.id)),
		);
		if (matches.length !== 1) throw new Error("Expected one directory member");
		super(ctx, matches[0]!);
	}
}

// A second local storage object for a migration of the same synthetic DID.
export function destination(source: MemberEnv): MemberEnv {
	return {
		...source,
		MEMBER: { ...source.MEMBER, id: "transfer-" + source.MEMBER.id },
	};
}
