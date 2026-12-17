/** Resolves @earendil-works/* as if imported from next to pi's node_modules (see pi-modules.mjs). */
let parentURL;

export async function initialize(data) {
	parentURL = data.parentURL;
}

export async function resolve(specifier, context, next) {
	if (specifier.startsWith("@earendil-works/")) return next(specifier, { ...context, parentURL });
	return next(specifier, context);
}
