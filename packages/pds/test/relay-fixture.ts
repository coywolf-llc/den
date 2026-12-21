import { env as bindings } from "./helpers";

// A new object per case, with the production entry's normal account lookup.
export function relayFixture(RELAYS = bindings.RELAYS) {
	const id = bindings.ACCOUNT.newUniqueId();
	const account = () => bindings.ACCOUNT.get(id);
	const namespace = {
		idFromName(name: string) {
			if (name !== "account") throw new Error("Wrong account name");
			return id;
		},
		get(key: DurableObjectId) {
			if (key !== id) throw new Error("Wrong account object");
			return account();
		},
	} as unknown as typeof bindings.ACCOUNT;
	return { env: { ...bindings, RELAYS, ACCOUNT: namespace }, account };
}
