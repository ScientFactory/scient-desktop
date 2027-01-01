const manuscriptExtension = /\.(?:tex|latex|ltx)$/iu;
export const isLatexManuscript = (path: string): boolean => manuscriptExtension.test(path);
