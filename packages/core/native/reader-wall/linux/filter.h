/* Pompom's reader wall on Linux: the seccomp filters, raw classic BPF (no libseccomp), shared by
 * the helper (wall.c, the first filter) and the shim (shim.c, the final one).
 * docs/picture-reader-plan.md, section 2 item 2 and section 3 step 3.
 *
 * Every block below starts and ends with the system call's number in the accumulator, so blocks
 * can be put in any order and each jump stays inside its own block. */
#pragma once
/* Which source this was built from: the bundle refuses a helper that does not say this one's sum
 * (scripts/bundle/reader.ts), so a stale or substituted helper never ships as the wall. */
#ifndef POMPOM_WALL_SOURCE
#define POMPOM_WALL_SOURCE "unknown"
#endif
__attribute__((used)) static const char pompom_wall_source[] =
    "pompom-wall-source:" POMPOM_WALL_SOURCE;
#include <errno.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <sys/syscall.h>
#include <unistd.h>

#if defined(__x86_64__)
#define WALL_ARCH AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define WALL_ARCH AUDIT_ARCH_AARCH64
#else
#error "the reader's wall is built for x86_64 and aarch64 only"
#endif

#define WALL_NR offsetof(struct seccomp_data, nr)
#define WALL_ARCH_AT offsetof(struct seccomp_data, arch)
/* The low 32 bits of an argument (little-endian on both architectures). */
#define WALL_ARG(i) offsetof(struct seccomp_data, args[i])

#define WALL_DENY(e) BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | ((e) & SECCOMP_RET_DATA))
#define WALL_ALLOW BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW)
#define WALL_KILL BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS)
#define WALL_LOAD_NR BPF_STMT(BPF_LD | BPF_W | BPF_ABS, WALL_NR)

/* The architecture checked first: a call through another architecture's entry ends the process.
 * On x86_64 the x32 entry (numbers from 0x40000000) is refused the same way. */
#if defined(__x86_64__)
#define WALL_ARCH_CHECK                                                    \
  BPF_STMT(BPF_LD | BPF_W | BPF_ABS, WALL_ARCH_AT),                        \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, WALL_ARCH, 1, 0), WALL_KILL,     \
      WALL_LOAD_NR, BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000, 0, 1), \
      WALL_KILL
#else
#define WALL_ARCH_CHECK                                                \
  BPF_STMT(BPF_LD | BPF_W | BPF_ABS, WALL_ARCH_AT),                    \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, WALL_ARCH, 1, 0), WALL_KILL, \
      WALL_LOAD_NR
#endif

/* nr == n: refused with errno e; otherwise on to the next block. */
#define WALL_BAN(n, e) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (n), 0, 1), WALL_DENY(e)

/* nr == n and the low word of argument a has none of `bits`: refused with errno e. */
#define WALL_BAN_UNLESS_BITS(n, a, bits, e)                         \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (n), 0, 3),                   \
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, WALL_ARG(a)),              \
      BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, (bits), 1, 0), WALL_DENY(e), \
      WALL_LOAD_NR

/* nr == n and the low word of argument a is not `value`: refused with errno e. */
#define WALL_BAN_UNLESS_EQ(n, a, value, e)                          \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (n), 0, 3),                   \
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, WALL_ARG(a)),              \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (value), 1, 0), WALL_DENY(e), \
      WALL_LOAD_NR

/* nr == n and the low word of argument a is `value`: refused with errno e. */
#define WALL_BAN_IF_EQ(n, a, value, e)                              \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (n), 0, 3),                   \
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, WALL_ARG(a)),              \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (value), 0, 1), WALL_DENY(e), \
      WALL_LOAD_NR

/* nr == n and the low word of argument a is neither 0 nor `self`: refused with errno e. For calls
 * naming a process, where 0 means the caller. */
#define WALL_BAN_UNLESS_SELF(n, a, self, e)                         \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (n), 0, 4),                   \
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, WALL_ARG(a)),              \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 2, 0),                 \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (self), 1, 0), WALL_DENY(e), \
      WALL_LOAD_NR

/* nr == n unless argument 0 is `which` and argument 1 is 0 or `self`: refused with errno e. For
 * setpriority (PRIO_PROCESS, the caller). */
#define WALL_BAN_UNLESS_WHICH_SELF(n, which, self, e)               \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (n), 0, 6),                   \
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, WALL_ARG(0)),              \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (which), 0, 3),           \
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, WALL_ARG(1)),              \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 2, 0),                 \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (self), 1, 0), WALL_DENY(e), \
      WALL_LOAD_NR

/* nr == n: argument a's low word must be one of the six values, or the call is refused with errno
 * e. For ioctl, whose request the kernel reads as 32 bits. */
#define WALL_ONLY_ARG(n, a, v0, v1, v2, v3, v4, v5, e)              \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (n), 0, 9),                   \
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, WALL_ARG(a)),              \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (v0), 6, 0),              \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (v1), 5, 0),              \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (v2), 4, 0),              \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (v3), 3, 0),              \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (v4), 2, 0),              \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (v5), 1, 0), WALL_DENY(e), \
      WALL_LOAD_NR

static inline int wall_install(struct sock_filter *f, unsigned short len, unsigned int flags) {
  struct sock_fprog prog = {.len = len, .filter = f};
  return (int)syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, flags, &prog);
}
