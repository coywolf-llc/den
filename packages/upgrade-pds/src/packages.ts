// Other projects share the Coywolf namespace. Never upgrade them with Den.
const packages = new Set([
	"@coywolf/den",
	"@coywolf/den-oauth-provider",
	"@coywolf/den-spaces",
	"@coywolf/den-space-conformance",
	"@coywolf/create-den",
	"@coywolf/upgrade-den",
]);

export function isDenPackage(name: string): boolean {
	return packages.has(name);
}
