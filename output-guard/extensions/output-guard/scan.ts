export type SshKeyKind =
	| "openssh-private-key"
	| "pem-private-key"
	| "putty-private-key"
	| "ssh2-private-key"
	| "ssh2-public-key"
	| "ssh-public-key";

export interface SshKeyMatch {
	kind: SshKeyKind;
	label: string;
}

const RULES: { kind: SshKeyKind; label: string; pattern: RegExp }[] = [
	{ kind: "openssh-private-key", label: "OpenSSH private key", pattern: /-----BEGIN OPENSSH PRIVATE KEY-----/ },
	{ kind: "ssh2-private-key", label: "SSH2 private key", pattern: /---- BEGIN SSH2 (?:ENCRYPTED )?PRIVATE KEY ----/ },
	{ kind: "putty-private-key", label: "PuTTY private key", pattern: /PuTTY-User-Key-File-[23]:/ },
	{ kind: "pem-private-key", label: "PEM private key", pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/ },
	{ kind: "ssh2-public-key", label: "SSH2 public key", pattern: /---- BEGIN SSH2 PUBLIC KEY ----/ },
	{
		kind: "ssh-public-key",
		label: "SSH public key",
		pattern:
			/(?<![A-Za-z0-9_@.-])(?:ssh-(?:rsa|dss|ed25519|ed448)|ecdsa-sha2-nistp(?:256|384|521)|sk-(?:ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com)(?:-cert-v01@openssh\.com)?\s+AAAA[A-Za-z0-9+/]{16,}={0,2}(?![A-Za-z0-9+/=])/,
	},
];

export function findSshKey(text: string): SshKeyMatch | undefined {
	if (!text) return undefined;
	for (const rule of RULES) {
		if (rule.pattern.test(text)) return { kind: rule.kind, label: rule.label };
	}
	return undefined;
}

export function findSshKeyInValue(value: unknown, seen = new WeakSet<object>()): SshKeyMatch | undefined {
	if (typeof value === "string") return findSshKey(value);
	if (value === null || typeof value !== "object") return undefined;
	if (seen.has(value)) return undefined;
	seen.add(value);
	if (Array.isArray(value)) {
		for (const item of value) {
			const match = findSshKeyInValue(item, seen);
			if (match) return match;
		}
		return undefined;
	}
	for (const item of Object.values(value)) {
		const match = findSshKeyInValue(item, seen);
		if (match) return match;
	}
	return undefined;
}
