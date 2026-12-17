/**
 * Keeping the chat window's sends where the user meant them. Plain node, no pi.
 *
 * - SendGuard: each tab has its own send target, so switching tabs (a click or Tab) with text in
 *   the input box changes who would get it. The first send after that is held with a notice; the
 *   next one goes.
 * - NameStash: naming a new group borrows the input box. What was in it is put aside meanwhile and
 *   given back when the naming ends, however it ends, so a group name never becomes a message and
 *   a draft never becomes a group name.
 * - Draft: what the window keeps of an unsent message across closing and opening it again.
 */

import type { TabKey } from "./tabs.ts";
import type { Choice } from "./timeline.ts";
import type { Target } from "./usermsg.ts";

/** An unsent message, the tab it was written on and the target chosen there (none: the tab's first). */
export interface Draft {
	text: string;
	tab: TabKey;
	choice?: Choice;
}

export class SendGuard {
	private held = false;

	/** The window moved from tab `before` to tab `after` with `boxText` in the input box. */
	noteTab(before: TabKey, after: TabKey, boxText: string): void {
		if (before !== after && boxText.trim() !== "") this.held = true;
	}

	/** Whether a send to `target` (shown as `label`) may go now; a held send is refused once. */
	check(_target: Target, label: string): { ok: true } | { ok: false; notice: string } {
		if (!this.held) return { ok: true };
		this.held = false;
		return { ok: false, notice: `Not sent: the tab changed, so the target is now [${label}]. Check it, then send again` };
	}

	/** The box was sent or emptied: nothing is held. */
	clear(): void {
		this.held = false;
	}
}

export class NameStash {
	private text: string | undefined;

	/** Naming starts: `boxText` is put aside (the caller empties the box). */
	begin(boxText: string): void {
		this.text = boxText;
	}

	/** Naming ends: what goes back into the box. */
	end(): string {
		const text = this.text ?? "";
		this.text = undefined;
		return text;
	}

	active(): boolean {
		return this.text !== undefined;
	}

	/** What was put aside, while naming. */
	saved(): string | undefined {
		return this.text;
	}
}
