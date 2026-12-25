/* Stands in for MSVC's cl.exe on a PC without it, for scripts/stage-file-exchange.ts only:
   passes the C sources, defines and output to `zig cc`. ZIG_EXE names the compiler. */
#include <process.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
int main(int argc, char **argv) {
  const char *zig = getenv("ZIG_EXE");
  const char *out[64] = {"zig", "cc", "-target", "x86_64-windows-gnu", "-O2", "-municode", "-w",
                         "-IC:/bct/evidence/driver/cl-include"};
  int n = 8;
  if (!zig) { fputs("ZIG_EXE is not set\n", stderr); return 2; }
  for (int i = 1; i < argc && n < 56; i++) {
    char *a = argv[i];
    size_t len = strlen(a);
    if (!strncmp(a, "/D_", 3) || !strncmp(a, "/DSCIENT", 8)) { a[0] = '-'; out[n++] = a; }
    else if (!strncmp(a, "/OUT:", 5)) { out[n++] = "-o"; out[n++] = a + 5; }
    else if (len > 2 && !strcmp(a + len - 2, ".c")) out[n++] = a;
  }
  out[n++] = "-ladvapi32"; out[n++] = "-lnetapi32"; out[n++] = "-lntdll"; out[n] = NULL;
  return (int)_spawnv(_P_WAIT, zig, out);
}
