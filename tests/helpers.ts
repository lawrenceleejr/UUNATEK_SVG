import { DOMParser } from "linkedom";
import { importSvg, type ImportOptions } from "../src/core/svg/import";

export const parse = (svg: string, o: ImportOptions = {}) =>
  importSvg(svg, { DOMParser: DOMParser as any, ...o });
