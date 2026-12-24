import assert from "node:assert/strict";
import { test } from "node:test";

import { findSshKey, findSshKeyInValue } from "../extensions/output-guard/scan.ts";

const PRIVATE_KEY = [
	"-----BEGIN OPENSSH PRIVATE KEY-----",
	"b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW",
	"QyNTUxOQAAACDummyDummyDummyDummyDummyDummyDummyDummyDummyDummyDum",
	"-----END OPENSSH PRIVATE KEY-----",
].join("\n");

const PUBLIC_KEY =
	"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl user@host";

test("detects OpenSSH, PEM, SSH2 and PuTTY private keys", () => {
	assert.equal(findSshKey(PRIVATE_KEY)?.kind, "openssh-private-key");
	assert.equal(findSshKey("-----BEGIN RSA PRIVATE KEY-----\nMIIE...").kind, "pem-private-key");
	assert.equal(findSshKey("-----BEGIN EC PRIVATE KEY-----").kind, "pem-private-key");
	assert.equal(findSshKey("-----BEGIN PRIVATE KEY-----").kind, "pem-private-key");
	assert.equal(findSshKey("-----BEGIN ENCRYPTED PRIVATE KEY-----").kind, "pem-private-key");
	assert.equal(findSshKey("---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----").kind, "ssh2-private-key");
	assert.equal(findSshKey("PuTTY-User-Key-File-2: ssh-rsa").kind, "putty-private-key");
	assert.equal(findSshKey("PuTTY-User-Key-File-3: ssh-ed25519").kind, "putty-private-key");
});

test("detects SSH public keys in OpenSSH and SSH2 formats", () => {
	assert.equal(findSshKey(PUBLIC_KEY)?.kind, "ssh-public-key");
	assert.equal(findSshKey(`authorized_keys: ${PUBLIC_KEY}`).kind, "ssh-public-key");
	assert.equal(findSshKey("ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQCtestkey").kind, "ssh-public-key");
	assert.equal(findSshKey("ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYtestkey").kind, "ssh-public-key");
	assert.equal(findSshKey("sk-ssh-ed25519@openssh.com AAAAGnNrLXNzaC1lZDI1NTE5testkey").kind, "ssh-public-key");
	assert.equal(findSshKey("ssh-ed25519-cert-v01@openssh.com AAAAIHNzaC1lZDI1NTE5testkey").kind, "ssh-public-key");
	assert.equal(findSshKey("---- BEGIN SSH2 PUBLIC KEY ----").kind, "ssh2-public-key");
});

test("does not flag ordinary text or incomplete key mentions", () => {
	for (const text of [
		"",
		"hello world",
		"ssh-ed25519 is a key type",
		"ssh-rsa AAA",
		"notssh-rsa AAAAC3NzaC1yc2EAAAADAQABAAABgQCtestkey",
		"-----BEGIN CERTIFICATE-----\nMIIB...",
		"-----BEGIN PUBLIC KEY-----\nMIIB...",
		"-----BEGIN SSH2 PUBLIC KEY ----".replace("---- ", "--- "),
	]) {
		assert.equal(findSshKey(text), undefined, text);
	}
});

test("JSON-escaped key text and nested values are found", () => {
	assert.equal(findSshKey('{"key":"-----BEGIN RSA PRIVATE KEY-----\\nMIIE"}')?.kind, "pem-private-key");
	assert.equal(
		findSshKeyInValue({ content: [{ type: "text", text: PUBLIC_KEY }], details: { nested: 1 } })?.kind,
		"ssh-public-key",
	);
	const cyclic: Record<string, unknown> = {};
	cyclic.self = cyclic;
	assert.equal(findSshKeyInValue(cyclic), undefined);
});
