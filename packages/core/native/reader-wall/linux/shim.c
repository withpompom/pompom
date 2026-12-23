/* Pompom's reader wall on Linux, the final filter (docs/picture-reader-plan.md, section 2 item 2).
 * Loaded into the reader's Node with LD_PRELOAD by the helper (wall.c); its constructor runs
 * before Node's main, so before any picture byte is read, and installs on every thread at once
 * (SECCOMP_FILTER_FLAG_TSYNC) a filter refusing execve and execveat, which the first filter had
 * to leave for the helper to start Node. It then marks the environment POMPOM_WALL_FINAL=1, which
 * the reader requires when walled, so a shim that failed to load stops the reader instead of
 * leaving execve open. Built as a shared object: gcc -O2 -shared -fPIC -o pompom-wall-shim.so. */
#define _GNU_SOURCE
#include "filter.h"
#include <stdio.h>
#include <stdlib.h>
#include <sys/prctl.h>

__attribute__((constructor)) static void pompom_wall_final(void) {
  unsetenv("LD_PRELOAD");
  /* Not dumpable (no other process of the same user may read its memory): set here, since the
   * helper's execve resets it. */
  if (prctl(PR_SET_DUMPABLE, 0)) _exit(126);
  struct sock_filter f[] = {
    WALL_ARCH_CHECK,
    WALL_BAN(__NR_execve, EPERM),
    WALL_BAN(__NR_execveat, EPERM),
    /* Not dumpable stays (set above, before this filter). */
    WALL_BAN_IF_EQ(__NR_prctl, 0, PR_SET_DUMPABLE, EPERM),
    WALL_ALLOW,
  };
  if (wall_install(f, (unsigned short)(sizeof f / sizeof f[0]), SECCOMP_FILTER_FLAG_TSYNC)) {
    fprintf(stderr, "pompom-wall-shim: the final filter could not be installed\n");
    _exit(126);
  }
  if (setenv("POMPOM_WALL_FINAL", "1", 1)) _exit(126);
}
