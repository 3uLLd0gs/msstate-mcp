import type { HrCorpus } from "./types.js";
let CORPUS: HrCorpus | null = null;
export function setHrCorpus(c: HrCorpus): void { CORPUS = c; }
export function getHrCorpus(): HrCorpus | null { return CORPUS; }
