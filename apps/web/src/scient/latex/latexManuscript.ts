const manuscriptExtension = /\.(?:tex|latex|ltx)$/iu;
export const isLatexManuscript = (path: string): boolean => manuscriptExtension.test(path);
export const latexBibliographyPath = (path: string): string =>
  path.replace(manuscriptExtension, ".bbl");
