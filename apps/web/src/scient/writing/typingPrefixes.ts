/**
 * Block prefixes typed at the start of a paragraph, matched against the paragraph's text up to
 * and including the typed space. Both writing editors offer the same gestures; each maps a match
 * to its own block types.
 */
export const HEADING_TYPING_PREFIX = /^(#{1,6})\s$/u;
export const QUOTE_TYPING_PREFIX = /^\s*>\s$/u;
export const BULLET_LIST_TYPING_PREFIX = /^\s*([-+*])\s$/u;
export const NUMBERED_LIST_TYPING_PREFIX = /^(\d+)\.\s$/u;
