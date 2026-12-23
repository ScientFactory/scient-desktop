// Conservative routing only. Resolution and ownership belong to the assembler.
export const INCLUDE_PATTERN =
  /\\(?:sub)?(?:input|include|subfile|subfileinclude|import|inputfrom|includefrom)(?![A-Za-z@])/u;
export const UNFOLLOWED = /\\(?:InputIfFileExists|@@?input|@iinput|@input@)(?![A-Za-z@])/u;
