// Slidev's own agent skill (slidevjs/slidev skills/slidev, MIT), vendored by
// scripts/fetch-slidev-skill.mjs, with what's different about writing a deck here.
import { AGENT_NOTES } from "./defs.ts";

const FILES = import.meta.glob<string>("./slidev-skill/**/*.md", { query: "?raw", import: "default" });
const REF_PREFIX = "./slidev-skill/references/";

export const REFERENCES = Object.keys(FILES)
	.filter((k) => k.startsWith(REF_PREFIX))
	.map((k) => k.slice(REF_PREFIX.length, -3))
	.sort();

/** SKILL.md with the notes above it, or one reference page by name ("core-syntax"). */
export async function readSkill(reference?: string): Promise<string> {
	if (!reference) {
		const skill = await FILES["./slidev-skill/SKILL.md"]!();
		const list = `\n\n## References\n\nRead one with get_slidev_skill({ reference: "<name>" }): ${REFERENCES.join(", ")}.\n`;
		return AGENT_NOTES + skill + list;
	}
	const name = reference.replace(/^references\//, "").replace(/\.md$/, "");
	const load = FILES[`${REF_PREFIX}${name}.md`];
	if (!load) throw new Error(`No reference named "${reference}". There are: ${REFERENCES.join(", ")}.`);
	return load();
}
