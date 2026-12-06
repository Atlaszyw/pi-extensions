/**
 * Who may write a session's registration file.
 *
 * Two processes can hold the same session (the same session file opened on a second node, or
 * a resumed session while the old process is still exiting). Each write reads the file first,
 * so without a tie-break the loser of that read-then-write race would overwrite the winner and
 * the *other* process would yield on its next write — the session would flap between them.
 *
 * `gen` is the takeover generation: a session start that takes the registration over writes
 * gen+1 of whatever it found. A stale writer therefore always loses to a newer one, and two
 * writers of the same generation are ordered by their owner string, which both sides compare
 * the same way.
 */
export interface Stamp {
	owner: string;
	gen: number;
}

export function holdsRegistration(mine: Stamp, theirs: Stamp): boolean {
	if (mine.owner === theirs.owner) return true;
	if (mine.gen !== theirs.gen) return mine.gen > theirs.gen;
	return mine.owner > theirs.owner;
}
