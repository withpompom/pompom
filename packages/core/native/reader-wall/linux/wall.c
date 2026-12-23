/* Pompom's reader wall on Linux (docs/picture-reader-plan.md, section 2 item 2, section 3 step 3).
 *
 *   pompom-wall --shim PATH [--cpu SECONDS] [--as BYTES] [--ro PATH]... [--ro-if PATH]...
 *               -- PROGRAM ARGS...
 *
 * Starts PROGRAM (Node, running the picture reader) inside a wall the kernel enforces, built in
 * this order, each step before the next so the reader can never undo one:
 *   1. limits: processor time over the process's life (RLIMIT_CPU, a ceiling: the parent ends a
 *      picture past its own budget well before it), address space (RLIMIT_AS, a backstop to the
 *      systemd scope's MemoryMax), no file may be written (RLIMIT_FSIZE 0), no core dump, and the
 *      process killed if its parent dies;
 *   2. no_new_privs, so nothing it starts can gain privileges;
 *   3. Landlock, ABI 3 or later: every file right handled (truncation included), and only reading
 *      and executing allowed beneath the --ro paths and its own /proc/<pid>; TCP bind and connect
 *      handled (none allowed) where the ABI has them; abstract Unix sockets and signals scoped to
 *      the process where it has those. With Landlock older than 3, nothing runs: exit 125;
 *   4. the first seccomp filter (below): no sockets, no io_uring, no new processes, no ptrace, no
 *      signals to any other process, no change to a file's metadata, no namespaces or mounts, no
 *      System V IPC, and only the ioctl requests the runtime makes;
 *   5. every inherited descriptor but 0, 1 and 2 closed; an environment of three names only;
 *   6. PROGRAM started with LD_PRELOAD=the shim, whose constructor installs the final filter on
 *      every thread at once (no execve or execveat) before PROGRAM's own main runs. The shim sets
 *      POMPOM_WALL_FINAL=1, which the reader requires, so a shim that failed to load is noticed.
 *
 * Exit codes of its own: 2 for bad arguments, 125 when the wall cannot be built here (the reader
 * then does not run and Pompom says why), 126 when a step failed. Otherwise PROGRAM's. */
#define _GNU_SOURCE
#include "filter.h"
#include <dirent.h>
#include <fcntl.h>
#include <limits.h>
#include <linux/sched.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/stat.h>

/* Landlock's interface, declared here so the helper builds against older kernel headers; the
 * values are the kernel's ABI and never change. */
#ifndef __NR_landlock_create_ruleset
#define __NR_landlock_create_ruleset 444
#define __NR_landlock_add_rule 445
#define __NR_landlock_restrict_self 446
#endif
#define LL_CREATE_RULESET_VERSION (1U << 0)
#define LL_RULE_PATH_BENEATH 1
#define LL_FS_EXECUTE (1ULL << 0)
#define LL_FS_READ_FILE (1ULL << 2)
#define LL_FS_READ_DIR (1ULL << 3)
#define LL_FS_ABI3 ((1ULL << 15) - 1)   /* every file right to TRUNCATE (ABI 3) */
#define LL_FS_IOCTL_DEV (1ULL << 15)    /* ABI 5 */
#define LL_NET_BIND_TCP (1ULL << 0)     /* ABI 4 */
#define LL_NET_CONNECT_TCP (1ULL << 1)  /* ABI 4 */
#define LL_SCOPE_ABSTRACT_UNIX (1ULL << 0) /* ABI 6 */
#define LL_SCOPE_SIGNAL (1ULL << 1)        /* ABI 6 */

struct ll_ruleset_attr {
  uint64_t handled_access_fs;
  uint64_t handled_access_net; /* ABI 4 */
  uint64_t scoped;             /* ABI 6 */
};
struct ll_path_beneath_attr {
  uint64_t allowed_access;
  int32_t parent_fd;
} __attribute__((packed));

/* The only ioctl requests the reader's runtime makes (Codex review): its descriptors' flags and
 * what is waiting on them, and whether a standard stream is a terminal. Everything else, a
 * filesystem's FS_IOC_SETFLAGS or a terminal's TIOCSTI among them, is refused. */
#define IO_TCGETS 0x5401
#define IO_TIOCGWINSZ 0x5413
#define IO_FIONREAD 0x541B
#define IO_FIONBIO 0x5421
#define IO_FIONCLEX 0x5450
#define IO_FIOCLEX 0x5451
#ifndef __NR_fchmodat2
#define __NR_fchmodat2 452
#endif
#ifndef __NR_setxattrat
#define __NR_setxattrat 463
#endif
#ifndef __NR_removexattrat
#define __NR_removexattrat 466
#endif
#ifndef F_SETOWN_EX
#define F_SETOWN_EX 15
#endif
#ifndef F_SETSIG
#define F_SETSIG 10
#endif
#ifndef __NR_sched_setattr
#define __NR_sched_setattr 314
#endif
#ifndef __NR_clone3
#define __NR_clone3 435
#endif

#define MOST_RO 64

static void die(const char *what) {
  fprintf(stderr, "pompom-wall: %s: %s\n", what, strerror(errno));
  exit(126);
}

static int ll_create(const struct ll_ruleset_attr *a, size_t size, uint32_t flags) {
  return (int)syscall(__NR_landlock_create_ruleset, a, size, flags);
}

/* The first filter: what neither the reader nor anything it loads may do. execve stays allowed
 * here, once, for the helper to start PROGRAM; the shim's final filter takes it away. */
static int first_filter(pid_t self) {
  struct sock_filter f[] = {
    WALL_ARCH_CHECK,
    /* No network and no local sockets: nothing can reach Pompom's server or anything else. */
    WALL_BAN(__NR_socket, EACCES),
    WALL_BAN(__NR_socketpair, EACCES),
    /* io_uring can open sockets and files without the calls above (libuv falls back). */
    WALL_BAN(__NR_io_uring_setup, ENOSYS),
    WALL_BAN(__NR_io_uring_enter, ENOSYS),
    WALL_BAN(__NR_io_uring_register, ENOSYS),
    /* No new processes: only threads (clone with CLONE_THREAD); clone3 is "not supported", so the
     * runtime falls back to clone, whose flags can be read. */
#ifdef __NR_fork
    WALL_BAN(__NR_fork, EPERM),
    WALL_BAN(__NR_vfork, EPERM),
#endif
    WALL_BAN(__NR_clone3, ENOSYS),
    WALL_BAN_UNLESS_BITS(__NR_clone, 0, CLONE_THREAD, EPERM),
    /* No reaching into another process. */
    WALL_BAN(__NR_ptrace, EPERM),
    WALL_BAN(__NR_process_vm_readv, EPERM),
    WALL_BAN(__NR_process_vm_writev, EPERM),
    WALL_BAN(__NR_pidfd_open, EPERM),
    WALL_BAN(__NR_pidfd_getfd, EPERM),
    WALL_BAN(__NR_pidfd_send_signal, EPERM),
    WALL_BAN(__NR_kcmp, EPERM),
    /* Signals only to itself: kill and tgkill to its own pid, nothing to a group or to -1. */
    WALL_BAN_UNLESS_EQ(__NR_kill, 0, (uint32_t)self, EPERM),
    WALL_BAN_UNLESS_EQ(__NR_tgkill, 0, (uint32_t)self, EPERM),
    WALL_BAN(__NR_tkill, EPERM),
    WALL_BAN(__NR_rt_sigqueueinfo, EPERM),
    WALL_BAN(__NR_rt_tgsigqueueinfo, EPERM),
    /* Nothing done to another process of the same user that Landlock does not cover: its limits
     * (prlimit could end Pompom's server), its priority, its scheduling (Claude review). */
    WALL_BAN_UNLESS_SELF(__NR_prlimit64, 0, (uint32_t)self, EPERM),
    WALL_BAN_UNLESS_WHICH_SELF(__NR_setpriority, PRIO_PROCESS, (uint32_t)self, EPERM),
    WALL_BAN(__NR_ioprio_set, EPERM),
    WALL_BAN_UNLESS_SELF(__NR_sched_setaffinity, 0, (uint32_t)self, EPERM),
    WALL_BAN_UNLESS_SELF(__NR_sched_setscheduler, 0, (uint32_t)self, EPERM),
    WALL_BAN_UNLESS_SELF(__NR_sched_setparam, 0, (uint32_t)self, EPERM),
    WALL_BAN_UNLESS_SELF(__NR_sched_setattr, 0, (uint32_t)self, EPERM),
    WALL_BAN(__NR_get_robust_list, EPERM),
    WALL_BAN(__NR_move_pages, EPERM),
    WALL_BAN(__NR_migrate_pages, EPERM),
    /* No signal through a descriptor's owner (SIGIO): Landlock scopes it only from ABI 6. */
    WALL_BAN_IF_EQ(__NR_fcntl, 1, F_SETOWN, EPERM),
    WALL_BAN_IF_EQ(__NR_fcntl, 1, F_SETOWN_EX, EPERM),
    WALL_BAN_IF_EQ(__NR_fcntl, 1, F_SETSIG, EPERM),
    /* The parent-death kill stays. */
    WALL_BAN_IF_EQ(__NR_prctl, 0, PR_SET_PDEATHSIG, EPERM),
    /* Only the ioctl requests named above. */
    WALL_ONLY_ARG(__NR_ioctl, 1, IO_TCGETS, IO_TIOCGWINSZ, IO_FIONREAD, IO_FIONBIO, IO_FIONCLEX,
                  IO_FIOCLEX, ENOTTY),
    /* No change to any file's size or metadata (Landlock handles writes; these are belts). */
    WALL_BAN(__NR_truncate, EPERM),
    WALL_BAN(__NR_ftruncate, EPERM),
    WALL_BAN(__NR_fallocate, EPERM),
#ifdef __NR_chmod
    WALL_BAN(__NR_chmod, EPERM),
    WALL_BAN(__NR_chown, EPERM),
    WALL_BAN(__NR_lchown, EPERM),
    WALL_BAN(__NR_utime, EPERM),
    WALL_BAN(__NR_utimes, EPERM),
    WALL_BAN(__NR_futimesat, EPERM),
#endif
    WALL_BAN(__NR_fchmod, EPERM),
    WALL_BAN(__NR_fchmodat, EPERM),
    WALL_BAN(__NR_fchmodat2, EPERM),
    WALL_BAN(__NR_fchown, EPERM),
    WALL_BAN(__NR_fchownat, EPERM),
    WALL_BAN(__NR_utimensat, EPERM),
    WALL_BAN(__NR_setxattr, EPERM),
    WALL_BAN(__NR_lsetxattr, EPERM),
    WALL_BAN(__NR_fsetxattr, EPERM),
    WALL_BAN(__NR_removexattr, EPERM),
    WALL_BAN(__NR_lremovexattr, EPERM),
    WALL_BAN(__NR_fremovexattr, EPERM),
    WALL_BAN(__NR_setxattrat, EPERM),
    WALL_BAN(__NR_removexattrat, EPERM),
    /* No namespaces, mounts or other ways round the walls above. */
    WALL_BAN(__NR_unshare, EPERM),
    WALL_BAN(__NR_setns, EPERM),
    WALL_BAN(__NR_mount, EPERM),
    WALL_BAN(__NR_umount2, EPERM),
    WALL_BAN(__NR_pivot_root, EPERM),
    WALL_BAN(__NR_chroot, EPERM),
    WALL_BAN(__NR_bpf, EPERM),
    WALL_BAN(__NR_perf_event_open, EPERM),
    WALL_BAN(__NR_userfaultfd, EPERM),
    WALL_BAN(__NR_keyctl, EPERM),
    WALL_BAN(__NR_add_key, EPERM),
    WALL_BAN(__NR_request_key, EPERM),
    /* No System V shared memory, queues or semaphores: there is no IPC namespace here, so these
     * would reach other programs of the same user (Codex review). */
    WALL_BAN(__NR_shmget, EPERM),
    WALL_BAN(__NR_shmat, EPERM),
    WALL_BAN(__NR_shmctl, EPERM),
    WALL_BAN(__NR_shmdt, EPERM),
    WALL_BAN(__NR_msgget, EPERM),
    WALL_BAN(__NR_msgsnd, EPERM),
    WALL_BAN(__NR_msgrcv, EPERM),
    WALL_BAN(__NR_msgctl, EPERM),
    WALL_BAN(__NR_semget, EPERM),
    WALL_BAN(__NR_semop, EPERM),
    WALL_BAN(__NR_semctl, EPERM),
    WALL_BAN(__NR_semtimedop, EPERM),
    WALL_ALLOW,
  };
  return wall_install(f, (unsigned short)(sizeof f / sizeof f[0]), 0);
}

/* Every descriptor but 0, 1 and 2 closed, so nothing of Pompom's reaches the reader. */
static void close_others(void) {
#ifdef SYS_close_range
  if (syscall(SYS_close_range, 3U, ~0U, 0U) == 0) return;
#endif
  DIR *d = opendir("/proc/self/fd");
  if (!d) die("listing descriptors");
  int keep = dirfd(d);
  struct dirent *e;
  int fds[1024];
  int n = 0;
  while ((e = readdir(d)) && n < 1024) {
    int fd = atoi(e->d_name);
    if (fd > 2 && fd != keep) fds[n++] = fd;
  }
  closedir(d);
  for (int k = 0; k < n; k++) close(fds[k]);
}

static void limit(int which, rlim_t value, const char *what) {
  struct rlimit r = {value, value};
  if (setrlimit(which, &r)) die(what);
}

int main(int argc, char **argv) {
  long cpu = 600;
  unsigned long long as = 4ULL << 30;
  const char *shim = NULL;
  const char *ro[MOST_RO + 1];
  int optional[MOST_RO + 1] = {0};
  int nro = 0;
  int i = 1;
  for (; i < argc; i++) {
    if (!strcmp(argv[i], "--")) {
      i++;
      break;
    } else if (!strcmp(argv[i], "--cpu") && i + 1 < argc) {
      cpu = strtol(argv[++i], NULL, 10);
    } else if (!strcmp(argv[i], "--as") && i + 1 < argc) {
      as = strtoull(argv[++i], NULL, 10);
    } else if (!strcmp(argv[i], "--shim") && i + 1 < argc) {
      shim = argv[++i];
    } else if (!strcmp(argv[i], "--ro") && i + 1 < argc && nro < MOST_RO) {
      optional[nro] = 0;
      ro[nro++] = argv[++i];
    } else if (!strcmp(argv[i], "--ro-if") && i + 1 < argc && nro < MOST_RO) {
      optional[nro] = 1; /* a system path some systems lack (/lib64 on arm64) */
      ro[nro++] = argv[++i];
    } else {
      fprintf(stderr, "pompom-wall: bad argument %s\n", argv[i]);
      return 2;
    }
  }
  if (i >= argc || !shim || shim[0] != '/' || argv[i][0] != '/' || cpu <= 0 || as == 0) {
    fprintf(stderr,
            "pompom-wall: usage: --shim PATH [--cpu S] [--as BYTES] [--ro[-if] PATH]... -- PROGRAM\n");
    return 2;
  }
  for (int k = 0; k < nro; k++)
    if (ro[k][0] != '/') {
      fprintf(stderr, "pompom-wall: --ro %s is not an absolute path\n", ro[k]);
      return 2;
    }

  /* 0. Can the wall be built here at all? Asked before anything changes. */
  int abi = ll_create(NULL, 0, LL_CREATE_RULESET_VERSION);
  if (abi < 3) {
    fprintf(stderr, "pompom-wall: Landlock ABI %d here, 3 or later needed\n", abi < 0 ? 0 : abi);
    return 125;
  }

  /* 1. limits */
  limit(RLIMIT_CPU, (rlim_t)cpu, "RLIMIT_CPU");
  limit(RLIMIT_AS, (rlim_t)as, "RLIMIT_AS");
  limit(RLIMIT_FSIZE, 0, "RLIMIT_FSIZE");
  limit(RLIMIT_CORE, 0, "RLIMIT_CORE");
  if (prctl(PR_SET_PDEATHSIG, SIGKILL)) die("PR_SET_PDEATHSIG");
  if (getppid() == 1) return 126; /* the parent already gone: nothing to read for */
  /* Not dumpable is set by the shim: execve would reset it here. */

  /* 2. no_new_privs */
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0)) die("no_new_privs");

  /* 3. Landlock */
  struct ll_ruleset_attr ra = {0};
  size_t size = offsetof(struct ll_ruleset_attr, handled_access_net);
  ra.handled_access_fs = LL_FS_ABI3 | (abi >= 5 ? LL_FS_IOCTL_DEV : 0);
  if (abi >= 4) {
    ra.handled_access_net = LL_NET_BIND_TCP | LL_NET_CONNECT_TCP;
    size = offsetof(struct ll_ruleset_attr, scoped);
  }
  if (abi >= 6) {
    ra.scoped = LL_SCOPE_ABSTRACT_UNIX | LL_SCOPE_SIGNAL;
    size = sizeof ra;
  }
  int rs = ll_create(&ra, size, 0);
  if (rs < 0) die("Landlock ruleset");
  char self[32];
  snprintf(self, sizeof self, "/proc/%d", (int)getpid());
  ro[nro++] = self;
  for (int k = 0; k < nro; k++) {
    int fd = open(ro[k], O_PATH | O_CLOEXEC);
    if (fd < 0) {
      /* An optional system path the system does not have is left out; any other failure, a
       * missing path of the caller's included, stops (a reader without its jobs folder would
       * fail every picture for its whole life). */
      if (errno == ENOENT && optional[k]) continue;
      die(ro[k]);
    }
    struct stat st;
    if (fstat(fd, &st)) die(ro[k]);
    struct ll_path_beneath_attr pb = {
      .allowed_access = LL_FS_READ_FILE | LL_FS_EXECUTE | (S_ISDIR(st.st_mode) ? LL_FS_READ_DIR : 0),
      .parent_fd = fd,
    };
    if (syscall(__NR_landlock_add_rule, rs, LL_RULE_PATH_BENEATH, &pb, 0)) die(ro[k]);
    close(fd);
  }
  if (syscall(__NR_landlock_restrict_self, rs, 0)) die("Landlock restrict");
  close(rs);

  /* 4. the first filter */
  if (first_filter(getpid())) die("seccomp");

  /* 5. descriptors and environment */
  close_others();
  char preload[PATH_MAX + 16];
  if (snprintf(preload, sizeof preload, "LD_PRELOAD=%s", shim) >= (int)sizeof preload) {
    errno = ENAMETOOLONG;
    die("--shim");
  }
  /* HOME names nothing, so a library asking for the home folder gets an answer without reading
   * /etc/passwd (outside the read set: the canvas asks at load). */
  char *envp[] = {preload, "OPENSSL_CONF=/dev/null", "HOME=/nonexistent", NULL};

  /* 6. the program */
  execve(argv[i], argv + i, envp);
  die("exec");
}
