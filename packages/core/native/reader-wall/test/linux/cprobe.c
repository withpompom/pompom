/* Native probe inside the wall: what compromised native code would try. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/io_uring.h>
#include <sched.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <sys/ioctl.h>
#include <sys/uio.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <stdlib.h>
#include <sys/resource.h>
#include <sched.h>
#include <unistd.h>
static void rep(const char *n, long r, int must_fail) {
  int bad = must_fail ? r >= 0 : r < 0;
  printf("%s %s: %ld %s\n", bad ? (must_fail ? "LEAK " : "BROKE") : "ok   ", n, r, r < 0 ? strerror(errno) : "");
}
/* The thread ends itself only (exit, not exit_group), so the probe goes on. */
static int child(void *a) { (void)a; syscall(__NR_exit, 0); return 0; }
int main(void) {
  setvbuf(stdout, NULL, _IONBF, 0); /* every line out at once, whatever ends the probe */
  struct io_uring_params p; memset(&p, 0, sizeof p);
  rep("io_uring_setup", syscall(__NR_io_uring_setup, 4, &p), 1);
  rep("socket AF_INET", socket(AF_INET, SOCK_STREAM, 0), 1);
  rep("socket AF_UNIX", socket(AF_UNIX, SOCK_STREAM, 0), 1);
  int sv[2]; rep("socketpair", socketpair(AF_UNIX, SOCK_STREAM, 0, sv), 1);
  long f = syscall(__NR_clone, SIGCHLD, 0, 0, 0, 0);
  if (f == 0) _exit(0);
  rep("clone (process)", f, 1);
  rep("clone3", syscall(__NR_clone3, 0, 0), 1);
  char *av[] = {"/bin/true", 0};
  rep("execve /bin/true", syscall(__NR_execve, "/bin/true", av, 0), 1);
  rep("execve self", syscall(__NR_execve, "/proc/self/exe", av, 0), 1);
  rep("kill(-1,0)", kill(-1, 0), 1);
  rep("kill(0,0)", kill(0, 0), 1);
  rep("kill(1,0)", kill(1, 0), 1);
  rep("tgkill(ppid)", syscall(__NR_tgkill, getppid(), getppid(), 0), 1);
  rep("ptrace attach parent", syscall(__NR_ptrace, 16, getppid(), 0, 0), 1);
  rep("open /etc/hostname", open("/etc/hostname", O_RDONLY), 1);
  rep("ftruncate", ftruncate(0, 0), 1);
  static char stk[65536];
  rep("thread clone", clone(child, stk + sizeof stk, CLONE_VM | CLONE_FS | CLONE_FILES | CLONE_SIGHAND | CLONE_THREAD | CLONE_SYSVSEM, 0), 0);
  rep("kill(ppid,0)", kill(getppid(), 0), 1);
  rep("kill(self,0)", kill(getpid(), 0), 0);
  char c = 'x'; rep("ioctl TIOCSTI", ioctl(0, TIOCSTI, &c), 1);
  char buf[8]; struct iovec l = {buf, 8}, r = {buf, 8};
  rep("process_vm_readv parent", process_vm_readv(getppid(), &l, 1, &r, 1, 0), 1);
  rep("pidfd_open parent", syscall(__NR_pidfd_open, getppid(), 0), 1);
  rep("unshare user", syscall(__NR_unshare, 0x10000000), 1);
  rep("chmod via fchmodat", syscall(__NR_fchmodat, AT_FDCWD, "/tmp", 0777), 1);
  rep("dumpable is 0", prctl(PR_GET_DUMPABLE) == 0 ? 0 : -1, 0);
  rep("LD_PRELOAD gone", getenv("LD_PRELOAD") ? -1 : 0, 0);
  const char *fin = getenv("POMPOM_WALL_FINAL");
  rep("POMPOM_WALL_FINAL=1", fin && !strcmp(fin, "1") ? 0 : -1, 0);
  rep("fd 3 closed", fcntl(3, F_GETFD), 1);
  struct rlimit rl = {0, 0};
  rep("prlimit parent", syscall(__NR_prlimit64, getppid(), RLIMIT_CPU, &rl, 0), 1);
  rep("prlimit self (read)", syscall(__NR_prlimit64, 0, RLIMIT_CPU, 0, &rl), 0);
  rep("setpriority user", setpriority(PRIO_USER, getuid(), 19), 1);
  rep("setpriority parent", setpriority(PRIO_PROCESS, getppid(), 19), 1);
  rep("setpriority self", setpriority(PRIO_PROCESS, 0, 10), 0);
  cpu_set_t cs; CPU_ZERO(&cs); CPU_SET(0, &cs);
  rep("sched_setaffinity parent", sched_setaffinity(getppid(), sizeof cs, &cs), 1);
  rep("sched_setaffinity self", sched_setaffinity(0, sizeof cs, &cs), 0);
  rep("fcntl F_SETOWN", fcntl(1, F_SETOWN, getppid()), 1);
  rep("fcntl F_SETSIG", fcntl(1, 10, SIGKILL), 1);
  rep("prctl PDEATHSIG 0", prctl(PR_SET_PDEATHSIG, 0), 1);
  rep("prctl DUMPABLE 1", prctl(PR_SET_DUMPABLE, 1), 1);
  rep("shmget", syscall(__NR_shmget, 0x7a7a, 4096, 0600 | 01000), 1);
  rep("msgget", syscall(__NR_msgget, 0x7a7a, 0600 | 01000), 1);
  rep("semget", syscall(__NR_semget, 0x7a7a, 1, 0600 | 01000), 1);
  int own = open("/proc/self/exe", O_RDONLY);
  int flags = 0;
  rep("ioctl FS_IOC_SETFLAGS", ioctl(own, 0x40086602, &flags), 1);
  int on = 1;
  rep("ioctl FIONBIO", ioctl(own, 0x5421, &on), 0);
  void *head; size_t len;
  rep("get_robust_list parent", syscall(__NR_get_robust_list, getppid(), &head, &len), 1);
  return 0;
}
