/** Something a step uses, and whether it is there already. */
export interface StepUse {
  /** `feat`, `cap`, or nothing for a part of another kind. */
  readonly kind: string | undefined;
  readonly name: string;
  readonly missing: boolean;
  /** What is written after it in parentheses, such as `off`. */
  readonly note: string | undefined;
}

export interface StepName {
  /** What is written in capitals in front, such as `NOREPRO`. */
  readonly flags: readonly string[];
  readonly uses: readonly StepUse[];
  readonly title: string;
}

const USE = /^(?:(feat|cap) )?(.+?) (YES|NEED)(?: \((.+)\))?$/;
const FLAG = /^[A-Z][A-Z0-9 ]+$/;

/**
 * Takes a step's name apart: `NOREPRO | feat clothing/saved YES | cap store restock NEED — Title`.
 * Flags may also stand alone in front of a title: `NOREPRO | Title`. A name written any other way
 * is all title.
 */
export function parseStepName(name: string): StepName {
  const plain: StepName = { flags: [], uses: [], title: name };
  const dash = name.indexOf(" — ");
  const parts = (dash === -1 ? name : name.slice(0, dash)).split(" | ").map((part) => part.trim());
  const title = (dash === -1 ? parts.pop()! : name.slice(dash + 3)).trim();
  if (title === "") return plain;
  const flags: string[] = [];
  const uses: StepUse[] = [];
  for (const part of parts) {
    const use = USE.exec(part);
    if (use !== null) {
      uses.push({ kind: use[1], name: use[2]!, missing: use[3] === "NEED", note: use[4] });
    } else if (FLAG.test(part)) {
      flags.push(part);
    } else {
      return plain;
    }
  }
  return { flags, uses, title };
}
